import { decryptField } from '../../src/security/encryption.js';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { vi } from 'vitest';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockMediaProvider } from '../../src/adapters/media.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import type { NormalizedMessage } from '../../src/conversation/webhook.js';
import {
  hasValidSensitiveMediaConsent, privacyAcknowledged, sensitiveIntakeAllowed,
  PRIVACY_NOTICE_VERSION,
} from '../../src/conversation/consent.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-19T00:00:00.000Z';
const ctx = { waHmacKey: key, fieldKey: key, keyVersion: 1, tokenKey: key, now };

function message(id: string, body: string): NormalizedMessage {
  return {
    kind: 'message', messageId: id, from: 'wa-consent',
    timestamp: now, type: 'text', text: body,
  };
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });

function mediaMessage(id: string): NormalizedMessage {
  return { kind: 'message', messageId: id, from: 'wa-consent', timestamp: now,
    type: 'document', mediaId: 'synthetic-media', mimeType: 'application/pdf' };
}

describe('sensitive media admission', () => {
  it('resumes the pending degree question when consent is given early', async () => {
    await handleInboundMessage(pool, ctx, message('early-start', 'START'));
    await handleInboundMessage(pool, ctx, message('early-ack', 'PRIVACY_ACK'));
    await handleInboundMessage(pool, ctx, message('early-consent', 'CONSENT_SENSITIVE'));
    const row = (await pool.query<{ cipher_minimal_payload: string }>(
      'SELECT cipher_minimal_payload FROM outbox WHERE id=$1', ['outbox:early-consent'])).rows[0]!;
    expect(decryptField(row.cipher_minimal_payload, key)).toContain('BACHELOR or MASTER');
  });
  it.each([['NO', 'Bangladesh'], ['YES', 'FAMILY']])('teaches explicit consent before requesting passport after %s', async (location, countryOrVisa) => {
    const reply = async (id: string) => {
      const result = await pool.query<{ cipher_minimal_payload: string }>('SELECT cipher_minimal_payload FROM outbox WHERE id=$1', [`outbox:${id}`]);
      return decryptField(result.rows[0]!.cipher_minimal_payload, key);
    };
    const first = await handleInboundMessage(pool, ctx, message('journey-start', 'START'));
    expect(await reply('journey-start')).toContain('PRIVACY_ACK');
    await handleInboundMessage(pool, ctx, message('journey-ack', 'PRIVACY_ACK'));
    expect(await reply('journey-ack')).toContain('BACHELOR');
    await handleInboundMessage(pool, ctx, message('journey-degree', 'BACHELOR'));
    expect(await reply('journey-degree')).toContain('YES or NO');
    await handleInboundMessage(pool, ctx, message('journey-location', location!));
    expect(await reply('journey-location')).toContain(location === 'NO' ? 'country' : 'FAMILY');
    await handleInboundMessage(pool, ctx, message('journey-ready', countryOrVisa!));
    const prompt = await reply('journey-ready');
    expect(prompt).toContain('CONSENT_SENSITIVE');
    expect(prompt).toContain('STOP');
    expect(prompt).toContain('withdraw');
    expect(prompt).not.toContain('Please send your PASSPORT');
    expect(await hasValidSensitiveMediaConsent(pool, { applicationId: first.applicationId!, contactId: first.contactId })).toBe(false);
    expect((await handleInboundMessage(pool, ctx, mediaMessage('journey-denied'))).kind).toBe('POLICY_BLOCKED');
    expect(await reply('journey-denied')).toContain('CONSENT_SENSITIVE');
    expect((await pool.query('SELECT id FROM documents')).rowCount).toBe(0);
    await handleInboundMessage(pool, ctx, message('journey-grant', 'CONSENT_SENSITIVE'));
    expect(await reply('journey-grant')).toContain('Please send your PASSPORT');
    expect((await handleInboundMessage(pool, ctx, mediaMessage('journey-upload'))).kind).toBe('MEDIA_STAGED');
  });
  it('requires privacy acknowledgement and explicit consent before recording media work', async () => {
    const first = await handleInboundMessage(pool, ctx, message('admit-start', 'START'));
    const enabled = { ...ctx, sensitiveMediaEnabled: true };
    const beforePrivacy = await handleInboundMessage(pool, enabled, mediaMessage('before-privacy'));
    expect(beforePrivacy.kind).toBe('POLICY_BLOCKED');
    await handleInboundMessage(pool, ctx, message('admit-ack', 'PRIVACY_ACK'));
    expect((await handleInboundMessage(pool, enabled, mediaMessage('before-consent'))).kind).toBe('POLICY_BLOCKED');
    expect((await pool.query('SELECT id FROM documents')).rowCount).toBe(0);
    expect((await pool.query("SELECT id FROM jobs WHERE kind IN ('ingest','extract')")).rowCount).toBe(0);
    await handleInboundMessage(pool, ctx, message('admit-grant', 'CONSENT_SENSITIVE'));
    expect((await handleInboundMessage(pool, enabled, mediaMessage('after-consent'))).kind).toBe('MEDIA_STAGED');
    await handleInboundMessage(pool, ctx, message('admit-stop', 'STOP'));
    const replies = (await pool.query('SELECT id FROM outbox')).rowCount;
    await pool.query("UPDATE applications SET status='AWAITING_OWNER_APPROVAL' WHERE id=$1", [first.applicationId]);
    expect((await handleInboundMessage(pool, enabled, mediaMessage('after-stop'))).kind).toBe('POLICY_BLOCKED');
    expect((await pool.query('SELECT id FROM documents')).rowCount).toBe(1);
    expect((await pool.query('SELECT id FROM outbox')).rowCount).toBe(replies);
  });
});

describe('queued media consent enforcement', () => {
  it.each([
    { kind: 'ingest', withdraw: true }, { kind: 'extract', withdraw: true },
    { kind: 'ingest', withdraw: false }, { kind: 'extract', withdraw: false },
  ])('blocks queued $kind when withdrawn=$withdraw or runtime intake disabled', async ({ kind, withdraw }) => {
    const first = await handleInboundMessage(pool, ctx, message('queue-start', 'START'));
    await handleInboundMessage(pool, ctx, message('queue-ack', 'PRIVACY_ACK'));
    await handleInboundMessage(pool, ctx, message('queue-grant', 'CONSENT_SENSITIVE'));
    await handleInboundMessage(pool, { ...ctx, sensitiveMediaEnabled: true }, mediaMessage('queued-media'));
    const doc = (await pool.query<{ id: string }>('SELECT id FROM documents')).rows[0]!;
    const root = await mkdtemp(join(process.env['TMPDIR'] ?? '/home/ubuntu/.hermes/cache/scratch', 'consent-'));
    try {
      const storage = new EncryptedFilesystemStorage(root);
      const bytes = syntheticOcrPdf([{ page: 1, text: 'Nationality: BGD' }]);
      await storage.put('synthetic.pdf', bytes, key);
      await pool.query("UPDATE documents SET state='STAGED' WHERE id=$1", [doc.id]);
      await pool.query("UPDATE document_parts SET staging_key='synthetic.pdf' WHERE document_id=$1", [doc.id]);
      const media = new MockMediaProvider();
      media.assets.set('synthetic-media', { bytes, mimeType: 'application/pdf' });
      const ocr = new MockDocumentAi('eu');
      const whatsapp = new RecordingWhatsappGateway();
      const resolve = vi.spyOn(media, 'resolve');
      const download = vi.spyOn(media, 'download');
      const read = vi.spyOn(storage, 'read');
      const processOcr = vi.spyOn(ocr, 'process');
      const processor = createDomainJobProcessor({
        pool, providers: { storage, media, ocr, whatsapp, ai: new MockVertexAi(),
          drive: new MockDriveAdapter(), sheets: new MockSheetsAdapter(), scanner: new MockScanner() },
        sensitiveMediaEnabled: withdraw,
        storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: root,
        maxFileBytes: 15728640, maxPages: 15, diskHighWatermark: 99, tempRetentionDays: 7,
        batchQuietSeconds: 0, reviewDeferSeconds: 600, serviceWindowHours: 24,
        approvedTemplates: [], spreadsheetId: 'synthetic', sheetTabId: 'Students', now: () => new Date(now),
      });
      if (withdraw) await handleInboundMessage(pool, ctx, message('queue-stop', 'STOP'));
      const replies = (await pool.query('SELECT id FROM outbox')).rowCount;
      await processor({ id: `queued-${kind}`, applicationId: first.applicationId, documentId: doc.id, kind });
      expect(resolve).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(processOcr).not.toHaveBeenCalled();
      expect((await pool.query('SELECT id FROM extractions')).rowCount).toBe(0);
      expect((await pool.query('SELECT id FROM outbox')).rowCount).toBe(replies);
      expect(whatsapp.sent).toHaveLength(0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('versioned consent capture', () => {
  it('records notice acknowledgement, explicit consent and revocation', async () => {
    const first = await handleInboundMessage(pool, ctx, message('c1', 'START'));
    expect(first.applicationId).not.toBeNull();
    const applicationId = first.applicationId!;

    await handleInboundMessage(pool, ctx, message('c2', 'PRIVACY_ACK'));
    const app = await pool.query<{ privacy_ack_at: Date | null; privacy_notice_version: string | null }>(
      'SELECT privacy_ack_at, privacy_notice_version FROM applications WHERE id=$1', [applicationId],
    );
    expect(app.rows[0]?.privacy_notice_version).toBe(PRIVACY_NOTICE_VERSION);
    expect(app.rows[0]?.privacy_ack_at).toBeInstanceOf(Date);
    expect(await privacyAcknowledged(pool, applicationId)).toBe(true);

    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId, contactId: first.contactId,
    })).toBe(false);

    const granted = await handleInboundMessage(pool, ctx, message('c3', 'CONSENT_SENSITIVE'));
    expect(granted.kind).toBe('CONSENT_GRANTED');
    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId, contactId: first.contactId,
    })).toBe(true);

    // Consent alone does not enable collection: the provider gate is still closed.
    expect(sensitiveIntakeAllowed({
      featureEnabled: false, consentValid: true, privacyAcked: true,
    })).toBe(false);

    const stopped = await handleInboundMessage(pool, ctx, message('c4', 'STOP'));
    expect(stopped.kind).toBe('STOP');
    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId, contactId: first.contactId,
    })).toBe(false);
    const withdrawn = await pool.query<{ state: string }>(
      'SELECT state FROM consent_records WHERE application_id=$1', [applicationId],
    );
    expect(withdrawn.rows[0]?.state).toBe('WITHDRAWN');
  });

  it('does not grant sensitive-media consent before the notice is acknowledged', async () => {
    const first = await handleInboundMessage(pool, ctx, message('c5', 'START'));
    const result = await handleInboundMessage(pool, ctx, message('c6', 'CONSENT_SENSITIVE'));
    expect(result.kind).toBe('IGNORED');
    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId: first.applicationId!, contactId: first.contactId,
    })).toBe(false);
  });
});
