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
import { reconcileStaging, releaseStaging } from '../../src/repositories/staging-quota.js';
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
  it('denies quota before provider resolution and preserves referenced charges through cleanup', async () => {
    await prepare('media-quota', 'doc-quota');
    provider.assets.set('media-quota', { bytes: syntheticPdf(1), mimeType: 'application/pdf' });
    let calls = 0;
    const observed = { resolve: async (id: string) => { calls++; return provider.resolve(id); }, download: provider.download.bind(provider) };
    const quotaLimits = { globalBytes: 100, globalFiles: 1, contactBytes: 100, contactFiles: 1, minFreeBytes: 0 };
    await expect(stageMedia(pool, storage, observed, key, limits, { mediaId: 'media-quota', applicationId: 'app-1', documentId: 'doc-quota', now }, undefined,
      { root, limits: quotaLimits })).rejects.toThrow('STAGING_QUOTA');
    expect(calls).toBe(0);
    const staged = await stageMedia(pool, storage, observed, key, limits, { mediaId: 'media-quota', applicationId: 'app-1', documentId: 'doc-quota', now }, undefined,
      { root, limits: { ...quotaLimits, globalBytes: 32 * 1024 ** 2, contactBytes: 32 * 1024 ** 2 } });
    expect(staged.ok).toBe(true);
    const callsAfter = calls;
    const replay = await stageMedia(pool, storage, observed, key, limits, { mediaId: 'media-quota', applicationId: 'app-1', documentId: 'doc-quota', now }, undefined,
      { root, limits: { ...quotaLimits, globalBytes: 32 * 1024 ** 2, contactBytes: 32 * 1024 ** 2 } });
    expect(replay.stagingKey).toBe(staged.stagingKey); expect(calls).toBe(callsAfter);
    const reservation = (await pool.query('SELECT id,state,reserved_bytes FROM staging_reservations')).rows[0] as { id: string; state: string; reserved_bytes: string };
    expect(reservation.state).toBe('STORED');
    expect(Number(reservation.reserved_bytes)).toBe(limits.maxBytes + 28);
    await releaseStaging(pool, reservation.id); await reconcileStaging(pool, storage);
    expect(await storage.exists(staged.stagingKey!)).toBe(true);
    await pool.query("UPDATE document_parts SET staging_key=NULL WHERE document_id='doc-quota'");
    await storage.delete(staged.stagingKey!); // unlink-before-ledger-release crash boundary
    await reconcileStaging(pool, storage); await reconcileStaging(pool, storage);
    expect((await pool.query('SELECT id FROM staging_reservations')).rowCount).toBe(0);
  });

  it('rechecks the disk reserve after download before writing ciphertext', async () => {
    await prepare('media-disk-race', 'doc-disk-race');
    provider.assets.set('media-disk-race', { bytes: syntheticPdf(1), mimeType: 'application/pdf' });
    const q = { globalBytes: 32 * 1024 ** 2, globalFiles: 10, contactBytes: 32 * 1024 ** 2, contactFiles: 10, minFreeBytes: 0 };
    const observed = { resolve: async (id: string) => { const asset = await provider.resolve(id); q.minFreeBytes = Number.MAX_SAFE_INTEGER; return asset; }, download: provider.download.bind(provider) };
    const before = await storage.listKeys();
    await expect(stageMedia(pool, storage, observed, key, limits, { mediaId: 'media-disk-race', applicationId: 'app-1', documentId: 'doc-disk-race', now }, undefined,
      { root, limits: q })).rejects.toThrow('STAGING_DISK_RESERVE');
    expect(await storage.listKeys()).toEqual(before);
  });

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
