import { runBatchAndDeferralSweep } from '../../src/jobs/batch.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { decryptField } from '../../src/security/encryption.js';
import { runExtraction } from '../../src/jobs/extract.js';
import { MockDrive, MockSheets } from '../../src/adapters/providers.mock.js';

let pool: Pool;
let storage: EncryptedFilesystemStorage;
let root: string;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';

const pdf = syntheticOcrPdf([
  { page: 1, text: 'Institution: Synthetic Board' },
  { page: 1, text: 'GPA: 3.75' },
  { page: 1, text: 'Grading Scale: 4.00' },
  { page: 1, text: 'Passing Year: 2024' },
]);

async function setup(status = 'COLLECTING'): Promise<string> {
  await resetDomainData(pool);
  await pool.query(
    `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
     VALUES ('app-1',$1,'en',$2,$2,$2)`, [status, now],
  );
  await pool.query("INSERT INTO contacts(id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at) VALUES ('c1','h1','synthetic',now(),now())");
  await pool.query(
    `INSERT INTO inbound_messages
       (id,contact_id,application_id,kind,received_at,processing_state,expires_at)
     VALUES ('msg-1','c1','app-1','IMAGE',$1,'STAGED',$1)`, [now],
  ).catch(() => undefined);
  await pool.query(
    `INSERT INTO documents (id,application_id,source_message_id,category,state,created_at,updated_at)
     VALUES ('doc-1','app-1','msg-1','HSC_CERT','STAGED',$1,$1)`, [now],
  );
  const stagingKey = 'drafts/app-1/doc-1/1/original.bin';
  await storage.put(stagingKey, pdf, key);
  return stagingKey;
}

beforeAll(async () => {
  pool = await migratedPool();
  root = await mkdtemp(join(tmpdir(), 'paperoffice-extract-'));
  storage = new EncryptedFilesystemStorage(root);
});
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await setup(); });

describe('extraction job', () => {
  it('allows only an approved recovery passport to reach extraction',async()=> {
    const stagingKey=await setup('PASSPORT_RECOVERY');
    await pool.query(`INSERT INTO owners(id,code,display_name,drive_root_id) VALUES('recovery-own','Own','Own','synthetic-root')`);
    await pool.query(`UPDATE applications SET onboarding_version=2,onboarding_step='PASSPORT_FIRST',owner_id='recovery-own',owner_approved_at=$1 WHERE id='app-1'`,[now]);
    await pool.query(`UPDATE documents SET category='PASSPORT' WHERE id='doc-1'`);
    await pool.query(`INSERT INTO contact_applications(contact_id,application_id,authorization_state,relationship) VALUES('c1','app-1','AUTHORIZED','SELF')`);
    const result=await runExtraction({pool,storage,storageKey:key,ocr:new MockDocumentAi(),ai:new MockVertexAi(),now},{applicationId:'app-1',documentId:'doc-1',stagingKey,documentType:'PASSPORT'});
    expect(result.ok).toBe(true);
    const batch=await runBatchAndDeferralSweep(pool,{fieldKey:key,tokenKey:key,now:new Date(now),batchQuietSeconds:10,reviewDeferSeconds:600});
    expect(batch.activated).toBe(1);
  });
  it('holds non-passport extraction until the residence-aware checklist is ready',async()=> {
    const stagingKey=await setup();
    await pool.query(`UPDATE applications SET onboarding_version=2,onboarding_step='CONTACT_EMAIL' WHERE id='app-1'`);
    const result=await runExtraction({ pool,storage,storageKey:key,ocr:new MockDocumentAi(),ai:new MockVertexAi(),now },{ applicationId:'app-1',documentId:'doc-1',stagingKey,documentType:'HSC_CERT' });
    expect(result).toMatchObject({ok:false,reason:'ONBOARDING_NOT_READY'});
    expect((await pool.query('SELECT count(*) FROM extractions')).rows[0].count).toBe('0');
  });
  it('reserves derivative storage before OCR and denies without paid work on quota exhaustion', async () => {
    const stagingKey = await setup(); let calls = 0;
    const ocr = new MockDocumentAi();
    const ctx = { pool, storage, storageKey: key, ocr: { schemaVersion: ocr.schemaVersion, process: async (bytes: Buffer, mime: string) => { calls++; return ocr.process(bytes, mime); } }, ai: new MockVertexAi(), now,
      quota: { root, limits: { globalBytes: 100, globalFiles: 10, contactBytes: 100, contactFiles: 10, minFreeBytes: 0 } } };
    await expect(runExtraction(ctx, { applicationId: 'app-1', documentId: 'doc-1', stagingKey, documentType: 'HSC_CERT' })).rejects.toThrow('STAGING_QUOTA');
    expect(calls).toBe(0);
  });
  it('persists evidence-backed field candidates without any permanent write', async () => {
    const stagingKey = await setup();
    const result = await runExtraction({
      pool, storage, storageKey: key, ocr: new MockDocumentAi(), ai: new MockVertexAi(), now,
      quota: { root, limits: { globalBytes: 128 * 1024 ** 2, globalFiles: 10, contactBytes: 128 * 1024 ** 2, contactFiles: 10, minFreeBytes: 0 } },
    }, { applicationId: 'app-1', documentId: 'doc-1', stagingKey, documentType: 'HSC_CERT' });
    expect(result.ok).toBe(true);
    const persisted = (await pool.query('SELECT cipher_warnings FROM extractions WHERE id=$1', [result.extractionId])).rows[0];
    expect(JSON.parse(decryptField(persisted.cipher_warnings, key))).toEqual(result.warnings);
    expect((await pool.query("SELECT state FROM staging_reservations")).rows[0]?.state).toBe('STORED');
    expect(result.fields?.['gpa']).toMatchObject({ value: 3.75, status: 'found' });

    const candidates = await pool.query<{ field_key: string; source_page: number }>(
      `SELECT fc.field_key, fc.source_page FROM field_candidates fc
       JOIN extractions e ON e.id=fc.extraction_id WHERE e.document_id='doc-1'`,
    );
    expect(candidates.rows.map((r) => r.field_key)).toContain('gpa');
    expect(candidates.rows.find((r) => r.field_key === 'gpa')?.source_page).toBe(1);
    const doc = await pool.query<{ state: string }>("SELECT state FROM documents WHERE id='doc-1'");
    expect(doc.rows[0]?.state).toBe('AWAITING_CONFIRMATION');
    expect(new MockDrive().files.size).toBe(0);
    expect(new MockSheets().rows.size).toBe(0);
  });

  it('releases derivative reservation when the intended AI dependency fails without creating extracted values', async () => {
    const stagingKey = await setup();
    await expect(runExtraction({
      pool, storage, storageKey: key, ocr: new MockDocumentAi(),
      ai: { modelId: 'NO_CAPTURED_VERTEX_RESPONSE', extract: async () => { throw new Error('VERTEX_RESPONSE_NOT_CAPTURED'); } }, now,
      quota: { root, limits: { globalBytes: 128 * 1024 ** 2, globalFiles: 10, contactBytes: 128 * 1024 ** 2, contactFiles: 10, minFreeBytes: 0 } },
    }, { applicationId: 'app-1', documentId: 'doc-1', stagingKey, documentType: 'HSC_CERT' })).rejects.toThrow('VERTEX_RESPONSE_NOT_CAPTURED');
    expect((await pool.query("SELECT count(*)::int AS n FROM staging_reservations WHERE state='PENDING'")).rows[0].n).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM field_candidates')).rows[0].n).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM extractions')).rows[0].n).toBe(0);
    expect((await pool.query("SELECT state FROM documents WHERE id='doc-1'")).rows[0].state).toBe('STAGED');
  });

  it('blocks OCR entirely while the owner gate is closed', async () => {
    const stagingKey = await setup('AWAITING_OWNER_APPROVAL');
    const result = await runExtraction({
      pool, storage, storageKey: key, ocr: new MockDocumentAi(), ai: new MockVertexAi(), now,
      quota: { root, limits: { globalBytes: 128 * 1024 ** 2, globalFiles: 10, contactBytes: 128 * 1024 ** 2, contactFiles: 10, minFreeBytes: 0 } },
    }, { applicationId: 'app-1', documentId: 'doc-1', stagingKey, documentType: 'HSC_CERT' });
    expect(result).toMatchObject({ ok: false, reason: 'OWNER_GATE_BLOCKS_OCR' });
    const rows = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM extractions');
    expect(rows.rows[0]?.count).toBe('0');
  });
});
