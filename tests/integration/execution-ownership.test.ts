import { spawn } from 'node:child_process';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockMediaProvider } from '../../src/adapters/media.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleDomainJob, recoverDueJobs } from '../../src/jobs/dispatcher.js';
import { ProviderHttpError } from '../../src/adapters/http.js';
import { claimJob, requeueJob, resolveUncertainProviderJob } from '../../src/repositories/ledger.js';
import { withTransaction } from '../../src/repositories/db.js';
import type { PgBoss } from 'pg-boss';
let pool: Pool;
const ref = { jobId: 'ownership', operation: 'extract' as const };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => {
  await resetDomainData(pool);
  await pool.query("INSERT INTO jobs(id,idempotency_key,kind,state,created_at,updated_at) VALUES('ownership','ownership','extract','QUEUED',now(),now())");
});
it('renews a slow extraction while independent recovery and dispatch run', async () => {
  let calls = 0;
  const first = handleDomainJob(pool, ref, async () => { calls++; await pause(1500); }, { leaseSeconds: 1, heartbeatMs: 50 });
  await pause(100);
  await pool.query("UPDATE jobs SET lease_until=now()+interval '200 milliseconds' WHERE id='ownership'");
  await pause(300);
  let published = 0;
  await recoverDueJobs(pool, { send: async () => { published++; } } as unknown as PgBoss, { republishAfterSeconds: 0 });
  const second = await handleDomainJob(pool, ref, async () => { calls++; });
  expect(second).toBe(false);
  expect(published).toBe(0);
  expect(await first).toBe(true);
  expect(calls).toBe(1);
});
it('quarantines an expired in-flight provider call instead of replaying it', async () => {
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>((r) => { entered = r; });
  const wait = new Promise<void>((r) => { release = r; });
  const first = handleDomainJob(pool, ref, async (job) => {
    await job.execution!.provider(async () => { entered(); await wait; });
  }, { leaseSeconds: 1, heartbeatMs: 60_000 });
  await ready;
  await pool.query("UPDATE jobs SET lease_until=now()-interval '1 second' WHERE id='ownership'");
  let replay = 0;
  expect(await handleDomainJob(pool, ref, async () => { replay++; })).toBe(false);
  await recoverDueJobs(pool, { send: async () => { replay++; } } as unknown as PgBoss);
  release();
  expect(await first).toBe(false);
  expect(replay).toBe(0);
  expect((await pool.query("SELECT state,last_error_code,provider_pending FROM jobs WHERE id='ownership'")).rows[0])
    .toMatchObject({ state: 'DEAD', last_error_code: 'PROVIDER_OUTCOME_UNCERTAIN', provider_pending: true });
});
async function extractionWorker(ocrHook: () => Promise<void> = async () => {}, aiHook: () => Promise<void> = async () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'po-ownership-'));
  const key = randomBytes(32);
  const storage = new EncryptedFilesystemStorage(root);
  await pool.query(`INSERT INTO applications(id,status,locale,privacy_ack_at,last_activity_at,created_at,updated_at)
    VALUES('app','COLLECTING','en',now(),now(),now(),now())`);
  await pool.query(`INSERT INTO contacts(id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at) VALUES('c','ownership','synthetic',now(),now())`);
  await pool.query(`INSERT INTO inbound_messages(id,contact_id,application_id,kind,received_at,processing_state,expires_at)
    VALUES('m','c','app','IMAGE',now(),'STAGED',now()+interval '1 day')`);
  await pool.query(`INSERT INTO consent_records(id,application_id,contact_id,purpose,notice_version,state,granted_at,created_at)
    VALUES('consent','app','c','SENSITIVE_MEDIA','synthetic','GRANTED',now(),now())`);
  await pool.query(`INSERT INTO documents(id,application_id,source_message_id,category,state,created_at,updated_at)
    VALUES('doc','app','m','HSC_CERT','STAGED',now(),now())`);
  await storage.put('original', syntheticOcrPdf([{ page: 1, text: 'Institution: Synthetic Board' }]), key);
  await pool.query(`INSERT INTO document_parts(id,document_id,part_code,staging_key,mime_type,created_at)
    VALUES('part','doc','SINGLE','original','application/pdf',now())`);
  await pool.query(`UPDATE jobs SET application_id='app',document_id='doc' WHERE id='ownership'`);
  let ocrCalls = 0; let aiCalls = 0;
  const ocr = new MockDocumentAi(); const ai = new MockVertexAi();
  const processor = createDomainJobProcessor({ pool, providers: {
    storage, ocr: { schemaVersion: ocr.schemaVersion, process: async (bytes, mime) => { ocrCalls++; await ocrHook(); return ocr.process(bytes, mime); } },
    ai: { modelId: ai.modelId, extract: async (result, type) => { aiCalls++; await aiHook(); return ai.extract(result, type); } },
    drive: new MockDriveAdapter(), sheets: new MockSheetsAdapter(), scanner: new MockScanner(),
    whatsapp: new RecordingWhatsappGateway(), media: new MockMediaProvider(),
  }, storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: root, maxFileBytes: 15_728_640,
  maxPages: 15, diskHighWatermark: 99, tempRetentionDays: 7, batchQuietSeconds: 0, reviewDeferSeconds: 600,
  serviceWindowHours: 24, approvedTemplates: [], spreadsheetId: 'synthetic', sheetTabId: 'Students' });
  return { processor, calls: () => ({ ocrCalls, aiCalls }), storage };
}
it('fences the production worker between OCR and AI after cancellation', async () => {
  const worker = await extractionWorker(async () => {
    await pool.query("UPDATE jobs SET state='DEAD',lease_token=NULL WHERE id='ownership'");
  });
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 0 });
  expect((await pool.query('SELECT count(*) FROM extractions')).rows[0].count).toBe('0');
});
it('stops before AI when consent is withdrawn during OCR', async () => {
  const worker = await extractionWorker(async () => {
    await pool.query("UPDATE consent_records SET state='WITHDRAWN',withdrawn_at=now()");
  });
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 0 });
  expect((await pool.query('SELECT count(*) FROM extractions')).rows[0].count).toBe('0');
});
it.each(['ocr', 'ai'])('keeps ownership during slow %s with real worker dispatch', async (stage) => {
  let entered!: () => void; let release!: () => void;
  const ready = new Promise<void>((r) => { entered = r; });
  const wait = new Promise<void>((r) => { release = r; });
  const slow = async () => { entered(); await wait; };
  const worker = await extractionWorker(stage === 'ocr' ? slow : undefined, stage === 'ai' ? slow : undefined);
  const first = handleDomainJob(pool, ref, worker.processor, { leaseSeconds: 1, heartbeatMs: 50 });
  await ready;
  await pause(1200);
  let publications = 0;
  expect(await recoverDueJobs(pool, { send: async () => { publications++; } } as unknown as PgBoss)).toBe(0);
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  const independent = await new Promise<{ claimed: boolean; publications: number }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--v8-pool-size=1','--import','tsx','tests/helpers/execution-child.ts'], {
      env: { UV_THREADPOOL_SIZE: '1', GOMAXPROCS: '1', PATH: '/usr/local/bin:/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir(), DATABASE_URL: process.env['DATABASE_URL']! },
      stdio: ['ignore','pipe','pipe'],
    });
    let output = ''; let error = '';
    child.stdout.on('data', (b) => { output += String(b); });
    child.stderr.on('data', (b) => { error += String(b); });
    child.once('error', reject);
    child.once('close', (code) => { if (code === 0) resolve(JSON.parse(output)); else reject(new Error(error)); });
  });
  release();
  expect(await first).toBe(true);
  expect(independent).toEqual({ claimed: false, publications: 0 });
  expect(publications).toBe(0);
  expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 1 });
  expect((await pool.query('SELECT count(*) FROM extractions')).rows[0].count).toBe('1');
});
it('rejects stale AI results without writing candidates or OCR derivatives', async () => {
  const worker = await extractionWorker(undefined, async () => {
    await pool.query("UPDATE jobs SET lease_token='replacement' WHERE id='ownership'");
  });
  let writes = 0;
  const put = worker.storage.put.bind(worker.storage);
  worker.storage.put = async (...args) => { writes++; return put(...args); };
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 1 });
  expect(writes).toBe(0);
  expect((await pool.query('SELECT count(*) FROM field_candidates')).rows[0].count).toBe('0');
  expect((await pool.query("SELECT lease_token,state FROM jobs WHERE id='ownership'")).rows[0])
    .toMatchObject({ lease_token: 'replacement', state: 'RUNNING' });
});
it('recovers a crashed worker before any provider call', async () => {
  await pool.query("UPDATE jobs SET state='RUNNING',lease_token='crashed',lease_until=now()-interval '1 second',attempt_count=1 WHERE id='ownership'");
  let published = 0; let calls = 0;
  expect(await recoverDueJobs(pool, { send: async () => { published++; } } as unknown as PgBoss)).toBe(1);
  expect(await handleDomainJob(pool, ref, async () => { calls++; })).toBe(true);
  expect(published).toBe(1); expect(calls).toBe(1);
  expect((await pool.query("SELECT attempt_count FROM jobs WHERE id='ownership'")).rows[0].attempt_count).toBe(2);
});
it('retries pre-provider failures and stops heartbeat after completion', async () => {
  expect(await handleDomainJob(pool, ref, async () => { throw new Error('TEMPORARY_LOCAL_FAILURE'); }, { heartbeatMs: 10 })).toBe(false);
  await pool.query("UPDATE jobs SET next_attempt_at=now()-interval '1 second' WHERE id='ownership'");
  expect(await handleDomainJob(pool, ref, async () => {}, { heartbeatMs: 10 })).toBe(true);
  const row = (await pool.query("SELECT updated_at,attempt_count FROM jobs WHERE id='ownership'")).rows[0];
  await pause(60);
  expect((await pool.query("SELECT updated_at,attempt_count FROM jobs WHERE id='ownership'")).rows[0]).toEqual(row);
  expect(row.attempt_count).toBe(2);
});
it('does not call OCR again for an already extracted document', async () => {
  const worker = await extractionWorker();
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(true);
  await pool.query("INSERT INTO jobs(id,idempotency_key,application_id,document_id,kind,state,created_at,updated_at) VALUES('another','another','app','doc','extract','QUEUED',now(),now())");
  expect(await handleDomainJob(pool, { ...ref, jobId: 'another' }, worker.processor)).toBe(false);
  expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 1 });
});
it('blocks another job identity for the same document while a provider is active', async () => {
  let entered!: () => void; let release!: () => void;
  const ready = new Promise<void>((r) => { entered = r; });
  const wait = new Promise<void>((r) => { release = r; });
  const worker = await extractionWorker(async () => { entered(); await wait; });
  const first = handleDomainJob(pool, ref, worker.processor);
  await ready;
  await pool.query("INSERT INTO jobs(id,idempotency_key,application_id,document_id,kind,state,created_at,updated_at) VALUES('another','another','app','doc','extract','QUEUED',now(),now())");
  let duplicate = 0;
  const second = await handleDomainJob(pool, { ...ref, jobId: 'another' }, async () => { duplicate++; });
  release();
  expect(await first).toBe(true);
  expect(second).toBe(false);
  expect(duplicate).toBe(0);
});
it('fails closed on a real database heartbeat failure during OCR', async () => {
  let entered!: () => void; let release!: () => void;
  const ready = new Promise<void>((r) => { entered = r; });
  const wait = new Promise<void>((r) => { release = r; });
  const worker = await extractionWorker(async () => { entered(); await wait; });
  try {
    const first = handleDomainJob(pool, ref, worker.processor, { heartbeatMs: 20 });
    await ready;
    await pool.query(`CREATE FUNCTION ownership_test_deny_renewal() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.state='RUNNING' AND NEW.state='RUNNING' AND NEW.lease_until>OLD.lease_until
        THEN RAISE EXCEPTION 'synthetic heartbeat failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER ownership_test_deny BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION ownership_test_deny_renewal()`);
    await pause(100);
    release();
    expect(await first).toBe(false);
    expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 0 });
    expect((await pool.query("SELECT state,provider_pending,last_error_code FROM jobs WHERE id='ownership'")).rows[0])
      .toMatchObject({ state: 'DEAD', provider_pending: true, last_error_code: 'PROVIDER_OUTCOME_UNCERTAIN' });
  } finally {
    release();
    await pool.query('DROP TRIGGER IF EXISTS ownership_test_deny ON jobs; DROP FUNCTION IF EXISTS ownership_test_deny_renewal()');
  }
});
it('withdrawal after AI prevents all extraction persistence', async () => {
  const worker = await extractionWorker(undefined, async () => {
    await pool.query("UPDATE consent_records SET state='WITHDRAWN',withdrawn_at=now()");
  });
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  expect((await pool.query('SELECT count(*) FROM extractions')).rows[0].count).toBe('0');
  expect((await pool.query('SELECT count(*) FROM field_candidates')).rows[0].count).toBe('0');
});
it('withdrawal before dispatch prevents staged-byte reads and all providers', async () => {
  const worker = await extractionWorker();
  await pool.query("UPDATE consent_records SET state='WITHDRAWN',withdrawn_at=now()");
  let reads = 0;
  const read = worker.storage.read.bind(worker.storage);
  worker.storage.read = async (...args) => { reads++; return read(...args); };
  await handleDomainJob(pool, ref, worker.processor);
  expect(reads).toBe(0);
  expect(worker.calls()).toEqual({ ocrCalls: 0, aiCalls: 0 });
});
it('keeps failed provider outcomes quarantined across recovery and distinct job IDs', async () => {
  const worker = await extractionWorker(async () => { throw new Error('RESPONSE_LOST'); });
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  let published = 0;
  expect(await recoverDueJobs(pool, { send: async () => { published++; } } as unknown as PgBoss)).toBe(0);
  await pool.query("INSERT INTO jobs(id,idempotency_key,application_id,document_id,kind,state,created_at,updated_at) VALUES('another','another','app','doc','extract','QUEUED',now(),now())");
  expect(await handleDomainJob(pool, { ...ref, jobId: 'another' }, worker.processor)).toBe(false);
  expect(published).toBe(0);
  expect(worker.calls()).toEqual({ ocrCalls: 1, aiCalls: 0 });
});
it('blocks generic claimJob and recoverDueJobs for a document with an uncertain or active extraction', async () => {
  const worker = await extractionWorker(async () => { throw new Error('RESPONSE_LOST'); });
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  await pool.query("INSERT INTO jobs(id,idempotency_key,application_id,document_id,kind,state,created_at,updated_at) VALUES('generic-second','generic-second','app','doc','extract','QUEUED',now(),now())");
  let published = 0;
  expect(await recoverDueJobs(pool, { send: async () => { published++; } } as unknown as PgBoss, { republishAfterSeconds: 0 })).toBe(0);
  expect(published).toBe(0);
  const claimed = await withTransaction(pool, (client) => claimJob(client, { leaseToken: 'generic-tok', leaseSeconds: 60, maxAttempts: 5 }));
  expect(claimed).toBeNull();
});
it('fails closed on blind requeue of provider_pending jobs and requires audited resolution', async () => {
  const worker = await extractionWorker(async () => { throw new Error('RESPONSE_LOST'); });
  expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
  await expect(withTransaction(pool, (client) => requeueJob(client, 'ownership')))
    .rejects.toThrow('PROVIDER_OUTCOME_UNCERTAIN_REQUIRES_RECONCILIATION');
  expect((await pool.query("SELECT state,provider_pending FROM jobs WHERE id='ownership'")).rows[0])
    .toEqual({ state: 'DEAD', provider_pending: true });
  await expect(withTransaction(pool, (client) => resolveUncertainProviderJob(client, 'ownership', '   ')))
    .rejects.toThrow('RESOLUTION_REASON_REQUIRED');
  const resolved = await withTransaction(pool, (client) => resolveUncertainProviderJob(client, 'ownership', 'VERIFIED_NO_PROVIDER_CHARGE'));
  expect(resolved).toBe(true);
  expect((await pool.query("SELECT state,provider_pending,last_error_code FROM jobs WHERE id='ownership'")).rows[0])
    .toEqual({ state: 'DEAD', provider_pending: false, last_error_code: 'PROVIDER_OUTCOME_UNCERTAIN' });
  expect((await pool.query("SELECT action,object_id,result_code FROM audit_events WHERE object_id='ownership'")).rows[0])
    .toEqual({ action: 'UNCERTAIN_PROVIDER_RESOLVED', object_id: 'ownership', result_code: 'VERIFIED_NO_PROVIDER_CHARGE' });
  expect(await withTransaction(pool, (client) => requeueJob(client, 'ownership'))).toBe(true);
  expect((await pool.query("SELECT state,provider_pending FROM jobs WHERE id='ownership'")).rows[0])
    .toEqual({ state: 'RETRY', provider_pending: false });
});

it('logs sanitized error details when quarantining a provider_pending job', async () => {
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const worker = await extractionWorker(async () => {
      throw new Error('VERTEX_HTTP_400 Bearer ya29.synthetic-secret-token-value id=987654321');
    });
    expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
    expect((await pool.query("SELECT state,last_error_code,provider_pending FROM jobs WHERE id='ownership'")).rows[0])
      .toEqual({ state: 'DEAD', last_error_code: 'PROVIDER_OUTCOME_UNCERTAIN', provider_pending: true });
    const logged = errSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('job ownership (extract) failed [PROCESSING_ERROR]');
    expect(logged).toContain('VERTEX_HTTP_400');
    expect(logged).not.toContain('ya29.synthetic-secret-token-value');
    expect(logged).not.toContain('987654321');
    expect(logged).toContain('[REDACTED]');
  } finally {
    errSpy.mockRestore();
  }
});

it('logs ProviderHttpError status when quarantining a provider_pending job', async () => {
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const worker = await extractionWorker(async () => {
      throw new ProviderHttpError('INVALID_INPUT', 'PROVIDER_ERROR', 400, null);
    });
    expect(await handleDomainJob(pool, ref, worker.processor)).toBe(false);
    expect((await pool.query("SELECT state,last_error_code,provider_pending FROM jobs WHERE id='ownership'")).rows[0])
      .toEqual({ state: 'DEAD', last_error_code: 'PROVIDER_OUTCOME_UNCERTAIN', provider_pending: true });
    const logged = errSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('job ownership (extract) failed [INVALID_INPUT] (status=400): PROVIDER_ERROR');
  } finally {
    errSpy.mockRestore();
  }
});

it('handles non-object thrown values without skipping failJob', async () => {
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await handleDomainJob(pool, ref, async () => {
      throw null;
    })).toBe(false);
    expect((await pool.query("SELECT state,last_error_code,provider_pending FROM jobs WHERE id='ownership'")).rows[0])
      .toEqual({ state: 'RETRY', last_error_code: 'PROCESSING_ERROR', provider_pending: false });
    const logged = errSpy.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(logged).toContain('job ownership (extract) failed [PROCESSING_ERROR]: null');
  } finally {
    errSpy.mockRestore();
  }
});
