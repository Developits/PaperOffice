import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { redactError } from '../../src/security/redaction.js';
import { sanitizeExportCell } from '../../src/domain/sheet-mapping.js';
import { MetaWhatsappGateway } from '../../src/adapters/whatsapp-rest.js';
import { SheetsRestAdapter } from '../../src/adapters/sheets-rest.js';
import { SHEET_HEADERS } from '../../src/adapters/google.mock.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { syntheticPdf, syntheticPng, validateMedia } from '../../src/adapters/media.js';

function makeMetaApp(overrides: Record<string, string> = {}) {
  const config = loadConfig({
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    WHATSAPP_PROVIDER: 'meta',
    META_VERIFY_TOKEN: 'verify-secret-token-xyz',
    META_APP_SECRET: 'meta-app-secret-xyz',
    META_WABA_ID: 'waba-synthetic-1',
    META_PHONE_NUMBER_ID: 'phone-synthetic-1',
    ADMIN_OPERATIONS_TOKEN: 'admin-ops-secret-xyz',
    ...overrides,
  });
  const pool = { query: async () => ({ rows: [] }) } as unknown as Pool;
  return createApp({
    config,
    pool,
    waHmacKey: Buffer.alloc(32, 1),
    fieldKey: Buffer.alloc(32, 2),
    adminAllowlist: [],
  });
}

function makeOpenWaApp() {
  const config = loadConfig({
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    WHATSAPP_PROVIDER: 'openwa',
    OPENWA_WEBHOOK_SECRET: 'openwa-webhook-secret-xyz',
    OPENWA_SESSION_ID: 'session-synthetic-1',
    ADMIN_OPERATIONS_TOKEN: 'admin-ops-secret-xyz',
  });
  const pool = { query: async () => ({ rows: [] }) } as unknown as Pool;
  return createApp({
    config,
    pool,
    waHmacKey: Buffer.alloc(32, 1),
    fieldKey: Buffer.alloc(32, 2),
    adminAllowlist: [],
  });
}

describe('P6.4 security negative tests — redaction and leaked callback/auth tokens', () => {
  it('scrubs Bearer tokens, query auth/callback tokens, secret headers and PEM keys from error messages', () => {
    const raw = new Error(
      'GET https://graph.facebook.com/v21/media?access_token=EAAG_SECRET_TOKEN&hub.verify_token=MY_VERIFY&api_key=K_SECRET '
      + 'Authorization: Bearer ya29.secret_oauth_token X-API-Key: openwa_key_val '
      + 'X-Admin-Token: admin_secret_val X-OpenWA-Signature: sha256=deadbeef '
      + '-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBg\n-----END PRIVATE KEY----- '
      + 'phone 8801712345678',
    );
    const redacted = redactError(raw);
    expect(redacted).not.toContain('EAAG_SECRET_TOKEN');
    expect(redacted).not.toContain('MY_VERIFY');
    expect(redacted).not.toContain('K_SECRET');
    expect(redacted).not.toContain('ya29.secret_oauth_token');
    expect(redacted).not.toContain('openwa_key_val');
    expect(redacted).not.toContain('admin_secret_val');
    expect(redacted).not.toContain('deadbeef');
    expect(redacted).not.toContain('MIIEvAIBADANBg');
    expect(redacted).not.toContain('8801712345678');
  });

  it('never leaks configured tokens in /readyz, /metrics, or webhook error responses and bounds Meta challenge', async () => {
    const metaApp = makeMetaApp();

    // Unauthorized admin endpoints must not echo tokens.
    for (const path of ['/readyz', '/metrics']) {
      const res = await metaApp.request(path, { headers: { 'x-admin-token': 'wrong-token' } });
      expect(res.status).toBe(403);
      const body = await res.text();
      expect(body).not.toContain('admin-ops-secret-xyz');
      expect(body).not.toContain('wrong-token');
    }

    // Wrong Meta verify_token rejected without leaking secret.
    const badVerify = await metaApp.request(
      '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=hello',
    );
    expect(badVerify.status).toBe(403);
    expect(await badVerify.text()).not.toContain('verify-secret-token-xyz');

    // Valid Meta verify_token with oversized challenge (>256 chars) is rejected; normal challenge has nosniff.
    const hugeChallenge = 'x'.repeat(300);
    const bigRes = await metaApp.request(
      `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret-token-xyz&hub.challenge=${hugeChallenge}`,
    );
    expect(bigRes.status).toBe(400);

    const okRes = await metaApp.request(
      '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-secret-token-xyz&hub.challenge=123456',
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await okRes.text()).toBe('123456');
  });
});

describe('P6.4 security negative tests — malformed JSON and DoS payload bounds', () => {
  it('rejects malformed JSON and oversized bodies on OpenWA and Meta webhooks', async () => {
    const openwa = makeOpenWaApp();
    const badJson = Buffer.from('{"event":"message.received", broken', 'utf8');
    const sig = 'sha256=' + createHmac('sha256', 'openwa-webhook-secret-xyz').update(badJson).digest('hex');
    const badRes = await openwa.request('/webhooks/openwa', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-openwa-signature': sig },
      body: badJson,
    });
    expect(badRes.status).toBe(400);

    // Non-object JSON array rejected cleanly.
    const arrBody = Buffer.from('[1,2,3]', 'utf8');
    const arrSig = 'sha256=' + createHmac('sha256', 'openwa-webhook-secret-xyz').update(arrBody).digest('hex');
    const arrRes = await openwa.request('/webhooks/openwa', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-openwa-signature': arrSig },
      body: arrBody,
    });
    expect(arrRes.status).toBe(400);

    // Oversize Meta body rejected with 413 before buffering.
    const meta = makeMetaApp();
    const huge = new Uint8Array(300 * 1024);
    const dosRes = await meta.request('/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: huge,
    });
    expect(dosRes.status).toBe(413);
  });
});

describe('P6.4 security negative tests — SSRF, protocol downgrade and redirect defenses', () => {
  it('blocks cloud metadata IPs, private hosts, file:// URLs, non-loopback http:// downgrades and embedded userinfo', async () => {
    let fetches = 0;
    const gw = new MetaWhatsappGateway({
      baseUrl: 'https://graph.facebook.com',
      graphVersion: 'v21.0',
      phoneNumberId: 'phone-1',
      accessToken: 'synthetic-token',
      allowedDownloadHosts: ['lookaside.fbsbx.com'],
    }, {
      retries: 0,
      fetchImpl: async () => {
        fetches += 1;
        return new Response(JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }), { status: 200 });
      },
    });

    await expect(gw.resolveMedia('media-1')).rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
    expect(fetches).toBe(1);

    // Direct download SSRF / protocol / userinfo checks must deny before any network fetch.
    await expect(gw.downloadMedia('https://169.254.169.254/latest/meta-data/')).rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
    await expect(gw.downloadMedia('https://10.0.0.1/internal')).rejects.toThrow('MEDIA_HOST_NOT_ALLOWED');
    await expect(gw.downloadMedia('file://lookaside.fbsbx.com/etc/passwd')).rejects.toThrow('MEDIA_PROTOCOL_NOT_ALLOWED');
    await expect(gw.downloadMedia('http://lookaside.fbsbx.com/media/1')).rejects.toThrow('MEDIA_PROTOCOL_NOT_ALLOWED');
    await expect(gw.downloadMedia('https://attacker:pass@lookaside.fbsbx.com/media/1')).rejects.toThrow('MEDIA_URL_USERINFO_NOT_ALLOWED');
    expect(fetches).toBe(1);
  });
});

describe('P6.4 security negative tests — formula injection, path traversal and media DoS bounds', () => {
  it('neutralizes spreadsheet formula payloads including leading spaces/newlines/control chars and writes RAW', async () => {
    expect(sanitizeExportCell('=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(sanitizeExportCell('+cmd|\' /C calc\'!A0')).toBe('\'+cmd|\' /C calc\'!A0');
    expect(sanitizeExportCell('-2+3')).toBe('\'-2+3');
    expect(sanitizeExportCell('@SUM(1,2)')).toBe('\'@SUM(1,2)');
    expect(sanitizeExportCell('  =IMPORTXML("http://evil","/")')).toBe('\'  =IMPORTXML("http://evil","/")');
    expect(sanitizeExportCell('\n=CMD()')).toBe('\'\n=CMD()');
    expect(sanitizeExportCell('\u0000+1')).toBe('\'\u0000+1');
    expect(sanitizeExportCell('Normal Student Name')).toBe('Normal Student Name');

    let capturedBody = '';
    const sheets = new SheetsRestAdapter({
      baseUrl: 'https://sheets.googleapis.com/v4',
      spreadsheetId: 'sheet-synthetic',
      tab: 'Students',
      tokens: { getToken: async () => 'synthetic-token' },
    }, {
      retries: 0,
      fetchImpl: async (_url, init) => {
        capturedBody = String(init?.body ?? '');
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    await sheets.updateCells(2, { [SHEET_HEADERS[0]!]: '=1+1' });
    expect(JSON.parse(capturedBody)).toMatchObject({ valueInputOption: 'RAW' });
  });

  it('rejects staging path traversal, null bytes and tampered ciphertext', async () => {
    const root = await mkdtemp(join(tmpdir(), 'po-p64-'));
    const storage = new EncryptedFilesystemStorage(root);
    const key = randomBytes(32);

    for (const badKey of ['../escape', 'a/../../escape', '/etc/passwd', 'a\\b', 'drafts/a\u0000.pdf', '']) {
      await expect(storage.put(badKey, Buffer.from('x'), key)).rejects.toThrow('STAGING_KEY_INVALID');
    }

    await storage.put('drafts/ok.bin', Buffer.from('sensitive-bytes'), key);
    await expect(storage.read('drafts/ok.bin', randomBytes(32))).rejects.toThrow();
  });

  it('rejects oversized files, fake MIME/magic bytes, encrypted PDFs and >15-page PDFs', () => {
    const limits = { maxBytes: 4096, maxPages: 15 };
    expect(validateMedia({ bytes: syntheticPng(), mimeType: 'application/pdf' }, limits)).toMatchObject({
      ok: false, reason: 'MIME_MISMATCH',
    });
    expect(validateMedia({ bytes: Buffer.alloc(5000, 0x25), mimeType: 'application/pdf' }, limits)).toMatchObject({
      ok: false, reason: 'OVERSIZE',
    });
    expect(validateMedia({ bytes: syntheticPdf(1, true), mimeType: 'application/pdf' }, limits)).toMatchObject({
      ok: false, reason: 'CORRUPT_OR_ENCRYPTED',
    });
    expect(validateMedia({ bytes: syntheticPdf(16), mimeType: 'application/pdf' }, limits)).toMatchObject({
      ok: false, reason: 'TOO_MANY_PAGES',
    });
  });
});
