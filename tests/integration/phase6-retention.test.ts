import { mkdtemp, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { runRetentionSweep } from '../../src/jobs/retention.js';

let pool: Pool;
let storage: EncryptedFilesystemStorage;
let storageRoot: string;
const key = randomBytes(32);
const now = new Date('2026-11-25T00:00:00.000Z');
const past = new Date(now.getTime() - 10 * 86_400_000).toISOString();

async function setup(): Promise<void> {
  await resetDomainData(pool);
  await pool.query(
    `INSERT INTO contacts (id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at)
     VALUES ('c1','h1','x',$1,$1)`, [past],
  );
  await pool.query(
    `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
     VALUES ('app-1','COLLECTING','en',$1,$1,$1)`, [past],
  );
  for (const [id, state, savedAt] of [
    ['doc-expired', 'AWAITING_CONFIRMATION', null],
    ['doc-saved', 'SAVED', past],
    ['doc-syncing', 'AWAITING_CONFIRMATION', null],
  ] as const) {
    await pool.query(
      `INSERT INTO documents (id,application_id,category,state,saved_at,created_at,updated_at)
       VALUES ($1,'app-1','HSC_CERT',$2,$3,$4,$4)`, [id, state, savedAt, past],
    );
    const stagingKey = `drafts/app-1/${id}/1/original.bin`;
    await storage.put(stagingKey, Buffer.from(`content-${id}`), key);
    await pool.query(
      `INSERT INTO document_parts
         (id,document_id,part_code,staging_key,temporary_expires_at,created_at)
       VALUES ($1,$2,'SINGLE',$3,$4,$4)`,
      [`part-${id}`, id, stagingKey, past],
    );
  }
  await storage.put('orphans/old.bin', Buffer.from('unreferenced'), key);
  const orphanDate = new Date(now.getTime() - 20 * 86_400_000);
  await utimes(join(storageRoot, 'orphans/old.bin'), orphanDate, orphanDate);
  await pool.query(
    `INSERT INTO extractions (id,document_id,revision,schema_version,status,created_at)
     VALUES ('ext-expired','doc-expired',1,'v1','VALIDATED',$1)`, [past],
  );
  await pool.query(
    `INSERT INTO confirmations
       (id,application_id,document_id,extraction_id,contact_id,token_hmac,status,expires_at,created_at)
     VALUES ('conf-expired','app-1','doc-expired','ext-expired','c1','tok','OPEN',$1,$1)`, [past],
  );
  await pool.query(
    `INSERT INTO confirmations
       (id,application_id,document_id,contact_id,token_hmac,status,expires_at,created_at)
     VALUES ('conf-syncing','app-1','doc-syncing','c1','tok2','CONFIRMED',$1,$1)`, [past],
  );
  await pool.query(
    `INSERT INTO sync_jobs
       (id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at)
     VALUES ('sync-1','app-1','doc-syncing','conf-syncing',1,'QUEUED','CONFIRMED',$1,$1)`, [past],
  );
}

beforeAll(async () => {
  pool = await migratedPool();
  storageRoot = await mkdtemp(join(tmpdir(), 'paperoffice-retention-'));
  storage = new EncryptedFilesystemStorage(storageRoot);
  await setup();
});
afterAll(async () => { await pool.end(); });

describe('retention and orphan sweep', () => {
  it('expires abandoned drafts, deletes post-sync originals and preserves unresolved sync files', async () => {
    const result = await runRetentionSweep(pool, storage, {
      now, tempRetentionDays: 7, postSyncRetentionHours: 24, orphanBufferDays: 14,
    });
    expect(result).toEqual({ expired: 1, postSyncDeleted: 1, orphans: 1 });
    expect(await storage.exists('drafts/app-1/doc-expired/1/original.bin')).toBe(false);
    expect(await storage.exists('drafts/app-1/doc-saved/1/original.bin')).toBe(false);
    expect(await storage.exists('drafts/app-1/doc-syncing/1/original.bin')).toBe(true);
    expect(await storage.exists('orphans/old.bin')).toBe(false);

    const states = await pool.query<{ id: string; state: string }>(
      `SELECT id, state FROM documents WHERE id IN ('doc-expired','doc-saved','doc-syncing') ORDER BY id`,
    );
    expect(states.rows.map((r) => r.state)).toEqual(['EXPIRED', 'SAVED', 'AWAITING_CONFIRMATION']);
    const confirmation = await pool.query<{ status: string }>(
      "SELECT status FROM confirmations WHERE id='conf-expired'",
    );
    expect(confirmation.rows[0]?.status).toBe('EXPIRED');
  });
});
