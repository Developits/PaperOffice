import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { ensureDefaultOwners } from '../../src/repositories/records.js';
import { GupshupWhatsappGateway } from '../../src/adapters/gupshup-rest.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';

let pool: Pool;
let mediaServer: http.Server;
let mediaBaseUrl = '';
const sentToGupshup: string[] = [];
const passportPdf = syntheticOcrPdf([
  { page: 1, text: 'Full Name: Gupshup Student' },
  { page: 1, text: 'Passport Number: B0045678' },
  { page: 1, text: 'Nationality: BGD' },
  { page: 1, text: 'Issuing Country: BGD' },
]);

const key = randomBytes(32);
const nowIso = '2026-11-22T10:00:00.000Z';

beforeAll(async () => {
  pool = await migratedPool();
  mediaServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/wa/api/v1/msg') {
        sentToGupshup.push(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: 'submitted', messageId: `gs-sent-${sentToGupshup.length}` }));
        return;
      }
      if (req.url === '/fm/wamedia/passport.pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end(passportPdf);
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => mediaServer.listen(0, '127.0.0.1', resolve));
  const addr = mediaServer.address();
  if (!addr || typeof addr === 'string') throw new Error('MEDIA_SERVER_ADDR');
  mediaBaseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => mediaServer.close(() => resolve()));
  await pool.end();
});

beforeEach(async () => {
  sentToGupshup.length = 0;
  await resetDomainData(pool);
  await ensureDefaultOwners(pool, { mukter: 'root-m', own: 'root-o' });
});

describe('POST /webhooks/gupshup end-to-end HTTP + PostgreSQL + worker flow', () => {
  it('handles root, healthz, probe, token guard, inbound file staging and Gupshup outbound dispatch', async () => {
    const config = loadConfig({
      DATABASE_URL: process.env['DATABASE_URL'] ?? 'postgresql://paperoffice:local_dev_only@127.0.0.1:5432/paperoffice',
      WHATSAPP_PROVIDER: 'gupshup',
      GUPSHUP_APP_NAME: 'PaperOffice',
      GUPSHUP_WEBHOOK_TOKEN: 'hook-secret',
      ADMIN_WA_ALLOWLIST: '8801700009999',
    });
    const app = createApp({
      config,
      pool,
      waHmacKey: key,
      fieldKey: key,
      adminAllowlist: ['8801700009999'],
      now: () => nowIso,
    });

    // Root + healthz
    const rootRes = await app.request('/');
    expect(rootRes.status).toBe(200);
    expect(await rootRes.json()).toMatchObject({
      service: 'PaperOffice', ok: true, whatsappProvider: 'gupshup', webhook: '/webhooks/gupshup',
    });

    // Reject missing/bad token, accept dashboard probe with x-gupshup-webhook-token header
    expect((await app.request('/webhooks/gupshup', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await app.request('/webhooks/gupshup', {
      method: 'POST',
      headers: { 'x-gupshup-webhook-token': 'wrong' },
      body: '{}',
    })).status).toBe(403);
    expect((await app.request('/webhooks/gupshup', {
      method: 'POST',
      headers: { 'x-gupshup-webhook-token': 'hook-secret' },
      body: '{}',
    })).status).toBe(200);

    // Send messages using x-gupshup-webhook-token custom header (Gupshup Dashboard setup)
    const postGs = (payload: unknown) => app.request('/webhooks/gupshup', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gupshup-webhook-token': 'hook-secret',
      },
      body: JSON.stringify(payload),
    });

    // Reject malformed JSON (400) and wrong app name (403)
    expect((await app.request('/webhooks/gupshup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gupshup-webhook-token': 'hook-secret' },
      body: '{invalid-json',
    })).status).toBe(400);
    expect((await postGs({
      app: 'OtherApp', version: 2, type: 'user-event', payload: { type: 'sandbox-start' },
    })).status).toBe(403);

    // Accept sandbox-start verification event cleanly without creating any student application
    expect((await postGs({
      app: 'PaperOffice', timestamp: 1718000000, version: 2, type: 'user-event',
      payload: { phone: '8801711112222', type: 'sandbox-start' },
    })).status).toBe(200);
    const appsAfterProbe = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM applications');
    expect(appsAfterProbe.rows[0]?.count).toBe('0');

    for (const [idx, text] of ['START', 'PRIVACY_ACK', 'CONSENT_SENSITIVE', 'BACHELOR', 'NO', 'BGD'].entries()) {
      const res = await postGs({
        app: 'PaperOffice', timestamp: 1718000000 + idx, version: 2, type: 'message',
        payload: { id: `gs-t-${idx}`, source: '8801711112222', type: 'text', payload: { text } },
      });
      expect(res.status).toBe(200);
    }

    // Duplicate message ID retry must be a safe no-op without duplicating inbox/jobs
    expect((await postGs({
      app: 'PaperOffice', timestamp: 1718000000, version: 2, type: 'message',
      payload: { id: 'gs-t-0', source: '8801711112222', type: 'text', payload: { text: 'START' } },
    })).status).toBe(200);
    const inboxCount = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM inbound_messages WHERE id='gs-t-0'`,
    );
    expect(inboxCount.rows[0]?.count).toBe('1');

    const fileRes = await postGs({
      app: 'PaperOffice', timestamp: 1718000099, version: 2, type: 'message',
      payload: {
        id: 'gs-f-1',
        source: '8801711112222',
        type: 'file',
        payload: {
          name: 'passport.pdf',
          url: `${mediaBaseUrl}/fm/wamedia/passport.pdf`,
          contentType: 'application/pdf',
        },
      },
    });
    expect(fileRes.status).toBe(200);

    // Run worker processor with real GupshupWhatsappGateway pointing at local test server
    const tempRoot = await mkdtemp(join(tmpdir(), 'paperoffice-gs-'));
    const gupshup = new GupshupWhatsappGateway({
      baseUrl: mediaBaseUrl,
      apiKey: 'test-key',
      appName: 'PaperOffice',
      sourceNumber: '8801700000000',
      allowedMediaHosts: ['127.0.0.1'],
    });
    const processor = createDomainJobProcessor({
      pool,
      providers: {
        whatsapp: gupshup,
        media: gupshup,
        ocr: new MockDocumentAi('eu'),
        ai: new MockVertexAi(),
        drive: new MockDriveAdapter(),
        sheets: new MockSheetsAdapter(),
        scanner: new MockScanner(),
        storage: new EncryptedFilesystemStorage(tempRoot),
      },
      storageKey: key,
      fieldKey: key,
      tokenKey: key,
      tempStorageRoot: tempRoot,
      maxFileBytes: 15_728_640,
      maxPages: 15,
      diskHighWatermark: 99,
      tempRetentionDays: 7,
      batchQuietSeconds: 0,
      reviewDeferSeconds: 600,
      serviceWindowHours: 24,
      approvedTemplates: ['STATUS', 'MISSING_LIST', 'OWNER_ASSIGNMENT', 'REMINDER'],
      spreadsheetId: 'sheet-gs',
      sheetTabId: 'Students',
      now: () => new Date(nowIso),
    });

    for (let round = 0; round < 6; round += 1) {
      const due = await pool.query<{
        id: string; application_id: string | null; document_id: string | null; kind: string;
      }>(`SELECT id, application_id, document_id, kind FROM jobs WHERE state IN ('QUEUED','RETRY') ORDER BY created_at`);
      if (due.rows.length === 0) break;
      for (const row of due.rows) {
        await handleDomainJob(pool, {
          jobId: row.id,
          applicationId: row.application_id,
          documentId: row.document_id,
          operation: row.kind as 'ingest' | 'extract' | 'sync' | 'dispatch' | 'reconcile',
        }, processor);
      }
    }

    // Verify Gupshup outbound API received the masked passport review preview!
    const allOutboundTexts = sentToGupshup.map((form) => {
      const msg = new URLSearchParams(form).get('message') ?? '{}';
      return (JSON.parse(msg) as { text?: string }).text ?? '';
    });
    expect(allOutboundTexts.some((t) => t.includes('••••5678') && t.includes('CONFIRM'))).toBe(true);
    expect(allOutboundTexts.every((t) => !t.includes('B0045678'))).toBe(true);

    // Verify Gupshup DLR webhook (`message-event`) reconciles UNKNOWN outbox entries cleanly
    await pool.query(`UPDATE outbox SET state='UNKNOWN' WHERE provider_message_id='gs-sent-1'`);
    const dlrRes = await postGs({
      app: 'PaperOffice', timestamp: 1718000200, version: 2, type: 'message-event',
      payload: { id: 'wamid.external', gsId: 'gs-sent-1', type: 'delivered', destination: '8801711112222' },
    });
    expect(dlrRes.status).toBe(200);
    const outboxRow = await pool.query<{ state: string }>(
      `SELECT state FROM outbox WHERE provider_message_id='gs-sent-1'`,
    );
    expect(outboxRow.rows[0]?.state).toBe('SENT');

    // Also verify enqueued, sent, read, failed message-event handling
    for (const statusType of ['enqueued', 'sent', 'read'] as const) {
      const res = await postGs({
        app: 'PaperOffice', timestamp: 1718000201, version: 2, type: 'message-event',
        payload: { id: 'wamid.ext2', gsId: 'gs-sent-1', type: statusType, destination: '8801711112222' },
      });
      expect(res.status).toBe(200);
    }
    await pool.query(`UPDATE outbox SET state='UNKNOWN' WHERE provider_message_id='gs-sent-2'`);
    const failedRes = await postGs({
      app: 'PaperOffice', timestamp: 1718000202, version: 2, type: 'message-event',
      payload: { id: 'gs-sent-2', type: 'failed', destination: '8801711112222' },
    });
    expect(failedRes.status).toBe(200);
    const retriedRow = await pool.query<{ state: string; last_error_code: string | null }>(
      `SELECT state, last_error_code FROM outbox WHERE id IN (
         SELECT id FROM outbox WHERE last_error_code='PROVIDER_FAILED'
       )`,
    );
    expect(retriedRow.rows[0]).toEqual({ state: 'RETRY', last_error_code: 'PROVIDER_FAILED' });
  });

  it('blocks sensitive media staging when DIRECT_SENSITIVE_MEDIA_ENABLED=false while returning 200 OK', async () => {
    const config = loadConfig({
      DATABASE_URL: process.env['DATABASE_URL'] ?? 'postgresql://paperoffice:local_dev_only@127.0.0.1:5432/paperoffice',
      WHATSAPP_PROVIDER: 'gupshup',
      GUPSHUP_APP_NAME: 'PaperOffice',
      GUPSHUP_WEBHOOK_TOKEN: 'hook-secret',
      DIRECT_SENSITIVE_MEDIA_ENABLED: 'false',
    });
    const app = createApp({
      config, pool, waHmacKey: key, fieldKey: key, adminAllowlist: [], now: () => nowIso,
    });
    const headers = { 'content-type': 'application/json', 'x-gupshup-webhook-token': 'hook-secret' };
    await app.request('/webhooks/gupshup', {
      method: 'POST', headers,
      body: JSON.stringify({
        app: 'PaperOffice', timestamp: 1718000300, version: 2, type: 'message',
        payload: { id: 'gs-pol-1', source: '8801711113333', type: 'text', payload: { text: 'START' } },
      }),
    });
    const mediaRes = await app.request('/webhooks/gupshup', {
      method: 'POST', headers,
      body: JSON.stringify({
        app: 'PaperOffice', timestamp: 1718000301, version: 2, type: 'message',
        payload: {
          id: 'gs-pol-2', source: '8801711113333', type: 'file',
          payload: { name: 'passport.pdf', url: `${mediaBaseUrl}/fm/wamedia/passport.pdf`, contentType: 'application/pdf' },
        },
      }),
    });
    expect(mediaRes.status).toBe(200);
    const docs = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM documents');
    expect(docs.rows[0]?.count).toBe('0');
    const ingestJobs = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM jobs WHERE kind='ingest'");
    expect(ingestJobs.rows[0]?.count).toBe('0');
  });
});
