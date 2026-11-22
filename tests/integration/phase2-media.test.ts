import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { withTransaction } from '../../src/repositories/db.js';
import { insertInboundDocument } from '../../src/repositories/records.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockMediaProvider, syntheticPdf, syntheticPng } from '../../src/adapters/media.js';
import { stageMedia } from '../../src/jobs/media.js';
import { MockDrive, MockSheets } from '../../src/adapters/providers.mock.js';

let pool: Pool;
let root: string;
let storage: EncryptedFilesystemStorage;
let provider: MockMediaProvider;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';
const limits = { maxBytes: 15_728_640, maxPages: 15 };

beforeAll(async () => {
  pool = await migratedPool();
  root = await mkdtemp(join(tmpdir(), 'paperoffice-media-'));
  storage = new EncryptedFilesystemStorage(root);
});
afterAll(async () => { await pool.end(); });
beforeEach(async () => {
  await resetDomainData(pool);
  provider = new MockMediaProvider();
});

async function prepare(mediaId: string, documentId: string): Promise<string> {
  const contactId = await withTransaction(pool, (c) => findOrCreateContact(c, {
    waAddress: 'wa-media', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
  }));
  await pool.query(
    `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
     VALUES ('app-1','AWAITING_OWNER_APPROVAL','en',$1,$1,$1)`, [now],
  );
  await withTransaction(pool, (c) => insertInboundDocument(c, {
    messageId: mediaId, contactId, applicationId: 'app-1', documentId,
    documentPartId: `part:${documentId}`, category: null,
    stagingKey: `pending:${documentId}`, byteSize: 0, sha256: '', mimeType: '', now,
  }));
  return contactId;
}

describe('media staging', () => {
  it('stages a valid file privately even while the owner gate is closed', async () => {
    await prepare('media-1', 'doc-1');
    provider.assets.set('media-1', { bytes: syntheticPdf(2), mimeType: 'application/pdf' });
    const outcome = await stageMedia(pool, storage, provider, key, limits, {
      mediaId: 'media-1', applicationId: 'app-1', documentId: 'doc-1', now,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.pageCount).toBe(2);
    expect(await storage.exists(outcome.stagingKey!)).toBe(true);
    const raw = await storage.read(outcome.stagingKey!, key);
    expect(raw.subarray(0, 5).toString()).toBe('%PDF-');
    const drive = new MockDrive();
    const sheets = new MockSheets();
    expect(drive.files.size).toBe(0);
    expect(sheets.rows.size).toBe(0);
  });

  it('quarantines invalid bytes without writing a staging object', async () => {
    await prepare('media-2', 'doc-2');
    provider.assets.set('media-2', { bytes: syntheticPng(), mimeType: 'application/pdf' });
    const outcome = await stageMedia(pool, storage, provider, key, limits, {
      mediaId: 'media-2', applicationId: 'app-1', documentId: 'doc-2', now,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe('MIME_MISMATCH');
    expect(await storage.exists(`drafts/app-1/doc-2/1/original.bin`)).toBe(false);
    const docs = await pool.query<{ state: string }>("SELECT state FROM documents WHERE id='doc-2'");
    expect(docs.rows[0]?.state).toBe('QUARANTINED');
  });
});
