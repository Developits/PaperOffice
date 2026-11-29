import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockMediaProvider } from '../../src/adapters/media.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { dispatchOutbox } from '../../src/jobs/outbox.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-19T00:00:00.000Z';
const ctx = { waHmacKey: key, fieldKey: key, keyVersion: 1, tokenKey: key, now,
  livePilotWaAllowlist: '15550000001' };
beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });
const message = (id: string, text: string, from = '15550000001') => ({
  kind: 'message' as const, messageId: id, from, timestamp: now, type: 'text' as const, text,
});

describe('controlled pilot durable boundaries', () => {
  it.each(['meta', 'gupshup', 'openwa'] as const)('reconciles %s callbacks only for stored allowed recipients without callback recipient PII', async (provider) => {
    await handleInboundMessage(pool, { ...ctx, livePilotWaAllowlist: '' }, message('allowed', 'START'));
    await handleInboundMessage(pool, { ...ctx, livePilotWaAllowlist: '' }, message('denied', 'START', '15550000002'));
    const contacts = (await pool.query<{ id: string }>('SELECT id FROM contacts ORDER BY created_at')).rows;
    const allowed = contacts[0]!.id;
    const denied = contacts[1]!.id;
    const app = createApp({ config: loadConfig({ DATABASE_URL: 'postgresql://synthetic/test', WHATSAPP_PROVIDER: provider,
      LIVE_PILOT_WA_ALLOWLIST: ctx.livePilotWaAllowlist, META_WABA_ID: 'waba', META_PHONE_NUMBER_ID: 'phone',
      META_APP_SECRET: 'synthetic', GUPSHUP_WEBHOOK_TOKEN: 'synthetic', OPENWA_WEBHOOK_SECRET: 'synthetic', OPENWA_SESSION_ID: 's' }),
      pool, fieldKey: key, waHmacKey: key, adminAllowlist: [] });
    for (const status of ['sent', 'delivered', 'read', ...(provider === 'openwa' ? ['pending'] : ['pending', 'enqueued']), 'failed']) {
      for (const contactId of [allowed, denied]) {
        await pool.query("UPDATE outbox SET state='UNKNOWN', provider_message_id=$2, next_attempt_at=NULL, updated_at='2020-01-01' WHERE contact_id=$1", [contactId, 'outgoing']);
        const before = (await pool.query('SELECT * FROM outbox WHERE contact_id=$1', [contactId])).rows;
        const body = JSON.stringify(provider === 'openwa'
          ? { event: 'message.ack', sessionId: 's', data: { messageId: 'outgoing', status } }
          : provider === 'gupshup' ? { type: 'message-event', payload: { id: 'outgoing', type: status } }
          : { object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
            metadata: { phone_number_id: 'phone' }, statuses: [{ id: 'outgoing', recipient_id: '15550000001', status, timestamp: '1' }],
          } }] }] });
        const digest = `sha256=${createHmac('sha256', 'synthetic').update(body).digest('hex')}`;
        const path = { meta: '/webhooks/whatsapp', gupshup: '/webhooks/gupshup', openwa: '/webhooks/openwa' }[provider];
        expect((await app.request(path, { method: 'POST', body, headers: { 'x-hub-signature-256': digest,
          'x-openwa-signature': digest, 'x-gupshup-webhook-token': 'synthetic' } })).status).toBe(200);
        const after = (await pool.query('SELECT * FROM outbox WHERE contact_id=$1', [contactId])).rows;
        if (contactId === denied) expect(after).toEqual(before);
        else if (['sent', 'delivered', 'read'].includes(status)) expect(after[0].state).toBe('SENT');
        else if (status === 'failed') expect(after[0].state).toBe('RETRY');
        else expect(after[0].updated_at).not.toEqual(before[0].updated_at);
        await pool.query('UPDATE outbox SET provider_message_id=NULL WHERE contact_id=$1', [contactId]);
      }
    }
    expect((await pool.query('SELECT id FROM contacts')).rowCount).toBe(2);
    expect((await pool.query('SELECT id FROM inbound_messages')).rowCount).toBe(2);
  });


  it('admits the allowed developer and sends only that contact, then cancels previously queued replies after restriction changes', async () => {
    expect((await handleInboundMessage(pool, ctx, message('start', 'START', '+15550000001'))).accepted).toBe(true);
    const contacts = await pool.query('SELECT id FROM contacts');
    expect(contacts.rowCount).toBe(1);
    expect((await handleInboundMessage(pool, ctx, message('denied', 'START', '15550000002'))).accepted).toBe(false);
    expect((await pool.query('SELECT id FROM inbound_messages')).rowCount).toBe(1);
    const gateway = new RecordingWhatsappGateway();
    const config = { fieldKey: key, approvedTemplates: [], serviceWindowHours: 24, now: new Date(now),
      livePilotWaAllowlist: ctx.livePilotWaAllowlist };
    expect((await dispatchOutbox(pool, gateway, config)).sent).toBe(1);
    expect(gateway.sent[0]?.toWaAddress).toBe('15550000001');
    await handleInboundMessage(pool, ctx, message('ack', 'PRIVACY_ACK'));
    expect((await dispatchOutbox(pool, gateway, { ...config, livePilotWaAllowlist: '15550000002' })).cancelled).toBe(1);
    expect(gateway.sent).toHaveLength(1);
  });

  it.each(['ingest', 'extract'] as const)('blocks already queued %s from a contact removed from pilot before provider calls', async (kind) => {
    const first = await handleInboundMessage(pool, ctx, message('start', 'START'));
    await handleInboundMessage(pool, ctx, message('ack', 'PRIVACY_ACK'));
    await handleInboundMessage(pool, ctx, message('consent', 'CONSENT_SENSITIVE'));
    await handleInboundMessage(pool, ctx, { kind: 'message', messageId: 'media', from: '15550000001', timestamp: now,
      type: 'document', mediaId: 'synthetic-media', mimeType: 'application/pdf' });
    const doc = (await pool.query<{ id: string }>('SELECT id FROM documents')).rows[0]!;
    const root = await mkdtemp(join(process.env['TMPDIR']!, 'pilot-'));
    try {
      const storage = new EncryptedFilesystemStorage(root);
      const bytes = syntheticOcrPdf([{ page: 1, text: 'Nationality: BGD' }]);
      await storage.put('synthetic.pdf', bytes, key);
      await pool.query("UPDATE documents SET state='STAGED' WHERE id=$1", [doc.id]);
      await pool.query("UPDATE document_parts SET staging_key='synthetic.pdf' WHERE document_id=$1", [doc.id]);
      const media = new MockMediaProvider();
      media.assets.set('synthetic-media', { bytes, mimeType: 'application/pdf' });
      const ocr = new MockDocumentAi('eu');
      const resolve = vi.spyOn(media, 'resolve'); const read = vi.spyOn(storage, 'read');
      const processOcr = vi.spyOn(ocr, 'process');
      const processor = createDomainJobProcessor({ pool,
        livePilotWaAllowlist: '15550000002',
        providers: { storage, media, ocr, whatsapp: new RecordingWhatsappGateway(), ai: new MockVertexAi(),
          drive: new MockDriveAdapter(), sheets: new MockSheetsAdapter(), scanner: new MockScanner() },
        storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: root,
        maxFileBytes: 15728640, maxPages: 15, diskHighWatermark: 99, tempRetentionDays: 7,
        batchQuietSeconds: 0, reviewDeferSeconds: 600, serviceWindowHours: 24,
        approvedTemplates: [], spreadsheetId: 'synthetic', sheetTabId: 'Students', now: () => new Date(now),
      });
      await processor({ id: `queued-${kind}`, applicationId: first.applicationId, documentId: doc.id, kind });
      expect(resolve).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(processOcr).not.toHaveBeenCalled();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
