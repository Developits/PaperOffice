import http from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { ensureDefaultOwners } from '../../src/repositories/records.js';
import { OpenWaWhatsappGateway } from '../../src/adapters/openwa-rest.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';

let pool: Pool;
let server: http.Server;
let baseUrl = '';
const sent: Array<{ chatId: string; text: string }> = [];
const passportPdf = syntheticOcrPdf([
  { page: 1, text: 'Full Name: OpenWA Student' },
  { page: 1, text: 'Passport Number: B0098765' },
  { page: 1, text: 'Nationality: BGD' },
  { page: 1, text: 'Issuing Country: BGD' },
]);

const key = randomBytes(32);
const nowIso = '2026-11-22T10:00:00.000Z';
const SESSION = 'session-1';
const SECRET = 'openwa-hook-secret';
const STUDENT = '8801711112222';
const CHAT = `${STUDENT}@c.us`;

beforeAll(async () => {
  pool = await migratedPool();
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === `/api/sessions/${SESSION}/messages/send-text`) {
        const parsed = JSON.parse(body) as { chatId: string; text: string };
        sent.push(parsed);
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ messageId: `openwa-sent-${sent.length}`, timestamp: 1_700_000_000 }));
        return;
      }
      if (req.url?.startsWith(`/api/sessions/${SESSION}/messages/`) && req.url.endsWith('/media')) {
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end(passportPdf);
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('SERVER_ADDRESS');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});

beforeEach(async () => {
  sent.length = 0;
  await resetDomainData(pool);
  await ensureDefaultOwners(pool, { mukter: 'root-m', own: 'root-o' });
});

function signed(payload: unknown): { body: string; headers: Record<string, string> } {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'x-openwa-signature': signature,
    },
  };
}

function message(id: string, text: string): Record<string, unknown> {
  return {
    event: 'message.received',
    timestamp: nowIso,
    sessionId: SESSION,
    idempotencyKey: `idem-${id}`,
    deliveryId: `delivery-${id}`,
    data: {
      id,
      from: CHAT,
      to: '8801700009999@c.us',
      chatId: CHAT,
      body: text,
      type: 'text',
      timestamp: 1_700_000_000,
      fromMe: false,
      isGroup: false,
      kind: 'individual',
    },
  };
}

describe('POST /webhooks/openwa end-to-end HTTP + PostgreSQL + worker flow', () => {
  it('verifies HMAC, stages media, sends OpenWA outbound and reconciles acknowledgements', async () => {
    const config = loadConfig({
      DATABASE_URL: process.env['DATABASE_URL']
        ?? 'postgresql://paperoffice:local_dev_only@127.0.0.1:5432/paperoffice',
      WHATSAPP_PROVIDER: 'openwa',
      OPENWA_BASE_URL: baseUrl,
      OPENWA_API_KEY: 'test-api-key',
      OPENWA_SESSION_ID: SESSION,
      OPENWA_WEBHOOK_SECRET: SECRET,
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

    const root = await app.request('/');
    expect(await root.json()).toMatchObject({
      whatsappProvider: 'openwa', webhook: '/webhooks/openwa',
    });

    expect((await app.request('/webhooks/openwa', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await app.request('/webhooks/openwa', {
      method: 'POST',
      headers: { 'x-openwa-signature': 'sha256=deadbeef' },
      body: '{}',
    })).status).toBe(403);

    const post = async (payload: unknown): Promise<Response> => {
      const signedPayload = signed(payload);
      return app.request('/webhooks/openwa', { method: 'POST', ...signedPayload });
    };

    for (const [index, text] of ['START', 'PRIVACY_ACK', 'CONSENT_SENSITIVE', 'BACHELOR', 'NO', 'BGD'].entries()) {
      const response = await post(message(`openwa-t-${index}`, text));
      expect(response.status).toBe(200);
    }

    // A retry of the same provider message id is a safe no-op.
    expect((await post(message('openwa-t-0', 'START'))).status).toBe(200);
    const inbox = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM inbound_messages WHERE id='openwa-t-0'`,
    );
    expect(inbox.rows[0]?.count).toBe('1');

    const documentResponse = await post({
      event: 'message.received',
      timestamp: nowIso,
      sessionId: SESSION,
      idempotencyKey: 'idem-openwa-f-1',
      deliveryId: 'delivery-openwa-f-1',
      data: {
        id: 'openwa-f-1',
        from: CHAT,
        to: '8801700009999@c.us',
        chatId: CHAT,
        body: '',
        type: 'document',
        timestamp: 1_700_000_100,
        fromMe: false,
        isGroup: false,
        kind: 'individual',
        media: { mimetype: 'application/pdf', filename: 'passport.pdf', omitted: true, sizeBytes: 4096 },
      },
    });
    expect(documentResponse.status).toBe(200);

    const tempRoot = await mkdtemp(join(tmpdir(), 'paperoffice-openwa-'));
    const openwa = new OpenWaWhatsappGateway({
      baseUrl,
      apiKey: 'test-api-key',
      sessionId: SESSION,
      protocol: 'session-api',
    });
    const processor = createDomainJobProcessor({
      pool,
      providers: {
        whatsapp: openwa,
        media: openwa,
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
      spreadsheetId: 'sheet-openwa',
      sheetTabId: 'Students',
      now: () => new Date(nowIso),
    });

    for (let round = 0; round < 6; round += 1) {
      const due = await pool.query<{
        id: string; application_id: string | null; document_id: string | null; kind: string;
      }>(`SELECT id, application_id, document_id, kind FROM jobs
          WHERE state IN ('QUEUED','RETRY') ORDER BY created_at`);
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

    const texts = sent.map((entry) => entry.text);
    expect(texts.some((text) => text.includes('••••8765') && text.includes('CONFIRM'))).toBe(true);
    expect(texts.every((text) => !text.includes('B0098765'))).toBe(true);
    expect(sent.every((entry) => entry.chatId === CHAT)).toBe(true);

    // OpenWA pending ack keeps UNKNOWN intact; delivered ack reconciles UNKNOWN to SENT.
    await pool.query(`UPDATE outbox SET state='UNKNOWN' WHERE provider_message_id='openwa-sent-1'`);
    const pendingResponse = await post({
      event: 'message.ack',
      timestamp: nowIso,
      sessionId: SESSION,
      idempotencyKey: 'idem-ack-0',
      deliveryId: 'delivery-ack-0',
      data: { messageId: 'openwa-sent-1', status: 'pending', chatId: CHAT },
    });
    expect(pendingResponse.status).toBe(200);
    const pendingOutbox = await pool.query<{ state: string }>(
      `SELECT state FROM outbox WHERE provider_message_id='openwa-sent-1'`,
    );
    expect(pendingOutbox.rows[0]?.state).toBe('UNKNOWN');

    const ackResponse = await post({
      event: 'message.ack',
      timestamp: nowIso,
      sessionId: SESSION,
      idempotencyKey: 'idem-ack-1',
      deliveryId: 'delivery-ack-1',
      data: { messageId: 'openwa-sent-1', status: 'delivered', chatId: CHAT },
    });
    expect(ackResponse.status).toBe(200);
    const outbox = await pool.query<{ state: string }>(
      `SELECT state FROM outbox WHERE provider_message_id='openwa-sent-1'`,
    );
    expect(outbox.rows[0]?.state).toBe('SENT');

    // OpenWA message.failed transitions an UNKNOWN outbox row back to RETRY with PROVIDER_FAILED.
    await pool.query(`UPDATE outbox SET state='UNKNOWN' WHERE provider_message_id='openwa-sent-2'`);
    const failedResponse = await post({
      event: 'message.failed',
      timestamp: nowIso,
      sessionId: SESSION,
      idempotencyKey: 'idem-fail-1',
      deliveryId: 'delivery-fail-1',
      data: { messageId: 'openwa-sent-2', status: 'failed', chatId: CHAT },
    });
    expect(failedResponse.status).toBe(200);
    const failedOutbox = await pool.query<{ state: string; last_error_code: string | null }>(
      `SELECT state, last_error_code FROM outbox WHERE state='RETRY' AND last_error_code='PROVIDER_FAILED'`,
    );
    expect(failedOutbox.rows).toHaveLength(1);
  });
});
