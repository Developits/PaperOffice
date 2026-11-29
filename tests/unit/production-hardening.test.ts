import { mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { OpenWaV5MediaProvider } from '../../src/adapters/openwa-developer-media.js';
import { MockDriveAdapter } from '../../src/adapters/google.mock.js';
import {
  decryptBackupBytes, encryptBackupBytes, pruneOldBackups, uploadEncryptedBackupToDrive,
} from '../../src/runtime/backup.js';

describe('production hardening — P0/P1 & Google Drive backups', () => {
  it('rejects oversized webhook POST bodies with 413 before buffering into memory', async () => {
    const config = loadConfig({
      DATABASE_URL: 'postgresql://synthetic',
      PROVIDER_MODE: 'mock',
      WHATSAPP_PROVIDER: 'openwa',
      OPENWA_WEBHOOK_SECRET: 'synthetic-secret',
      OPENWA_SESSION_ID: 'session-1',
    });
    const app = createApp({
      config,
      pool: {} as Pool,
      waHmacKey: randomBytes(32),
      fieldKey: randomBytes(32),
      adminAllowlist: [],
    });

    const oversize = Buffer.alloc(300 * 1024, 0x41);
    const res = await app.request('/webhooks/openwa', {
      method: 'POST',
      headers: { 'x-openwa-signature': 'sha256=bad' },
      body: oversize,
    });
    expect(res.status).toBe(413);
  });

  it('rejects oversized webhook POST bodies across gupshup and meta routes too', async () => {
    const oversize = Buffer.alloc(300 * 1024, 0x42);
    for (const [provider, path, extra] of [
      ['gupshup', '/webhooks/gupshup?token=secret-token', { GUPSHUP_WEBHOOK_TOKEN: 'secret-token' }],
      ['meta', '/webhooks/whatsapp', { META_APP_SECRET: 's', META_WABA_ID: 'w', META_PHONE_NUMBER_ID: 'p' }],
    ] as const) {
      const config = loadConfig({
        DATABASE_URL: 'postgresql://synthetic',
        PROVIDER_MODE: 'mock',
        WHATSAPP_PROVIDER: provider,
        ...extra,
      });
      const app = createApp({
        config,
        pool: {} as Pool,
        waHmacKey: randomBytes(32),
        fieldKey: randomBytes(32),
        adminAllowlist: [],
      });
      const res = await app.request(path, { method: 'POST', body: oversize });
      expect(res.status).toBe(413);
    }
  });

  it('enforces constant-time admin token verification on /metrics', async () => {
    const config = loadConfig({
      DATABASE_URL: 'postgresql://synthetic',
      ADMIN_OPERATIONS_TOKEN: 'synthetic-admin-token-123',
    });
    const app = createApp({
      config,
      pool: {} as Pool,
      waHmacKey: randomBytes(32),
      fieldKey: randomBytes(32),
      adminAllowlist: [],
    });
    expect((await app.request('/metrics')).status).toBe(403);
    expect((await app.request('/metrics', { headers: { 'x-admin-token': 'wrong' } })).status).toBe(403);
    expect((await app.request('/metrics', { headers: { 'x-admin-token': 'synthetic-admin-token-123' } })).status).toBe(200);
  });

  it('validates OPENWA_MEDIA_MODE=production-v5 config and rejects public hosts or mock scanner', () => {
    const valid = {
      DATABASE_URL: 'postgresql://synthetic',
      PROVIDER_MODE: 'live',
      WHATSAPP_PROVIDER: 'openwa',
      OPENWA_MEDIA_MODE: 'production-v5',
      OPENWA_BASE_URL: 'http://openwa:8080',
      OPENWA_API_KEY: 'synthetic',
      OPENWA_SESSION_ID: 'session-1',
      OPENWA_WEBHOOK_SECRET: 'synthetic-hook',
      SCANNER_MODE: 'native',
      SCANNER_SOCKET_PATH: '/run/paperoffice-validator/validate.sock',
      DIRECT_SENSITIVE_MEDIA_ENABLED: 'true',
      LIVE_MESSAGING_ONLY: 'false',
    };
    expect(loadConfig(valid).OPENWA_MEDIA_MODE).toBe('production-v5');
    expect(() => loadConfig({ ...valid, OPENWA_BASE_URL: 'https://evil.example' })).toThrow('OPENWA_PRODUCTION_V5_REQUIRES');
    expect(() => loadConfig({ ...valid, SCANNER_MODE: 'mock' })).toThrow('OPENWA_PRODUCTION_V5_REQUIRES');
    expect(() => loadConfig({ ...valid, LIVE_MESSAGING_ONLY: 'true', DIRECT_SENSITIVE_MEDIA_ENABLED: 'false' })).toThrow('OPENWA_PRODUCTION_V5_REQUIRES');
  });

  it('OpenWaV5MediaProvider allows private Docker hostname and both @c.us and @lid JIDs while rejecting public hosts', async () => {
    expect(() => new OpenWaV5MediaProvider({
      baseUrl: 'http://public.example.com:8080',
      apiKey: 'k',
      sessionId: 's',
    })).toThrow('OPENWA_V5_MEDIA_CONFIGURATION');

    const provider = new OpenWaV5MediaProvider({
      baseUrl: 'http://openwa:8080',
      apiKey: 'k',
      sessionId: 's',
    });
    const cusId = `openwa|v1|${Buffer.from('8801711112222@c.us').toString('base64url')}|${Buffer.from('false_8801711112222@c.us_ABC123').toString('base64url')}`;
    const lidId = `openwa|v1|${Buffer.from('123456789012345@lid').toString('base64url')}|${Buffer.from('false_123456789012345@lid_XYZ789').toString('base64url')}`;
    expect((await provider.resolve(cusId)).url).toContain('http://openwa:8080/api/messages/get?messageId=');
    expect((await provider.resolve(lidId)).url).toContain('http://openwa:8080/api/messages/get?messageId=');
  });

  it('encrypts, uploads to Google Drive with readback verification, rejects plaintext, and prunes old local backups', async () => {
    const key = randomBytes(32);
    const dump = Buffer.from('-- synthetic pg_dump\nSELECT 1;\n', 'utf8');
    const encrypted = encryptBackupBytes(dump, key);
    expect(encrypted.toString('utf8')).not.toContain('SELECT 1');
    expect(decryptBackupBytes(encrypted, key)).toEqual(dump);
    expect(() => decryptBackupBytes(encrypted, randomBytes(32))).toThrow();

    const drive = new MockDriveAdapter();
    await expect(uploadEncryptedBackupToDrive(drive, {
      folderId: 'backup-folder-1',
      filename: 'plain.sql',
      encryptedBytes: dump,
    })).rejects.toThrow('BACKUP_MUST_BE_ENCRYPTED_BEFORE_UPLOAD');

    const receipt = await uploadEncryptedBackupToDrive(drive, {
      folderId: 'backup-folder-1',
      filename: 'paperoffice-2026-11-27.sql.enc',
      encryptedBytes: encrypted,
    });
    expect(receipt.byteSize).toBe(encrypted.length);
    expect(drive.files.get(receipt.fileId)?.parentId).toBe('backup-folder-1');

    const dir = await mkdtemp(join(tmpdir(), 'paperoffice-backup-prune-'));
    const nowMs = Date.parse('2026-11-27T00:00:00Z');
    const oldDate = new Date(nowMs - 20 * 86_400_000);
    const freshDate = new Date(nowMs - 2 * 86_400_000);
    for (const [name, date] of [
      ['paperoffice-old-1.sql.enc', oldDate],
      ['paperoffice-old-2.sql.enc', new Date(nowMs - 19 * 86_400_000)],
      ['paperoffice-fresh-1.sql.enc', freshDate],
      ['paperoffice-fresh-2.sql.enc', new Date(nowMs - 1 * 86_400_000)],
      ['backup.key', oldDate],
    ] as const) {
      const p = join(dir, name);
      await writeFile(p, 'synthetic');
      await utimes(p, date, date);
    }
    const deleted = await pruneOldBackups(dir, 14, { nowMs, minKeep: 2 });
    expect(deleted.sort()).toEqual(['paperoffice-old-1.sql.enc', 'paperoffice-old-2.sql.enc']);
  });
});
