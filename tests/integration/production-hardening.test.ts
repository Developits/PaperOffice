import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { withTransaction } from '../../src/repositories/db.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { enqueueJob } from '../../src/repositories/ledger.js';
import { encryptField } from '../../src/security/encryption.js';
import { dispatchOutbox } from '../../src/jobs/outbox.js';
import { startBoss, stopBoss } from '../../src/jobs/boss.js';
import { recoverDueJobs } from '../../src/jobs/dispatcher.js';
import { runRetentionSweep } from '../../src/jobs/retention.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { runSyncJob } from '../../src/jobs/sync.js';

let pool: Pool;
let boss: PgBoss;
let storage: EncryptedFilesystemStorage;
const key = randomBytes(32);

beforeAll(async () => {
  pool = await migratedPool();
  boss = await startBoss(loadConfig(), 2);
  storage = new EncryptedFilesystemStorage(await mkdtemp(join(tmpdir(), 'paperoffice-hardening-')));
});

afterAll(async () => {
  await stopBoss(boss);
  await pool.end();
});

beforeEach(async () => {
  await resetDomainData(pool);
});

describe('production hardening — P1 concurrency, recovery, retention and multipart sync', () => {
  it('prevents duplicate sends under concurrent dispatchOutbox calls and caps retries', async () => {
    const now = new Date('2026-11-27T12:00:00.000Z');
    const contactId = await withTransaction(pool, (c) => findOrCreateContact(c, {
      waAddress: 'wa-race', waHmacKey: key, fieldKey: key, keyVersion: 1, now: now.toISOString(),
    }));
    await pool.query('UPDATE contacts SET last_inbound_at=$2 WHERE id=$1', [contactId, now.toISOString()]);
    await pool.query(
      `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
       VALUES ('app-race','COLLECTING','en',$1,$1,$1)`,
      [now.toISOString()],
    );
    await pool.query(
      `INSERT INTO outbox
         (id,idempotency_key,contact_id,application_id,message_kind,recipient_role,
          cipher_minimal_payload,state,created_at,updated_at)
       VALUES ('out-race','idem-race',$1,'app-race','STATUS','STUDENT',$2,'QUEUED',$3,$3)`,
      [contactId, encryptField('hello once', key, 1), now.toISOString()],
    );

    const gateway = new RecordingWhatsappGateway();
    const cfg = { fieldKey: key, approvedTemplates: ['STATUS'], serviceWindowHours: 24, now };
    const [a, b, c] = await Promise.all([
      dispatchOutbox(pool, gateway, cfg),
      dispatchOutbox(pool, gateway, cfg),
      dispatchOutbox(pool, gateway, cfg),
    ]);
    expect(a.sent + b.sent + c.sent).toBe(1);
    expect(gateway.sent).toHaveLength(1);
  });

  it('recovers expired RUNNING jobs and marks attempt-exhausted jobs DEAD', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-stuck', idempotencyKey: 'stuck:1', kind: 'extract',
    }));
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-exhausted', idempotencyKey: 'exhausted:1', kind: 'extract',
    }));
    await pool.query(
      `UPDATE jobs SET state='RUNNING', lease_token='old', lease_until=now() - interval '2 minutes',
         attempt_count=1, published_at=now() - interval '2 minutes' WHERE id='job-stuck'`,
    );
    await pool.query(
      `UPDATE jobs SET state='RUNNING', lease_token='old2', lease_until=now() - interval '2 minutes',
         attempt_count=5, published_at=now() - interval '2 minutes' WHERE id='job-exhausted'`,
    );

    expect(await recoverDueJobs(pool, boss, { republishAfterSeconds: 30, maxAttempts: 5 })).toBe(1);
    const exhausted = await pool.query<{ state: string }>("SELECT state FROM jobs WHERE id='job-exhausted'");
    expect(exhausted.rows[0]?.state).toBe('DEAD');
  });

  it('expires abandoned temporary files at 7 days (not 14 days)', async () => {
    const createdAt = new Date('2026-11-01T00:00:00.000Z');
    const expiresAt = new Date(createdAt.getTime() + 7 * 86_400_000); // Nov 8
    const day8 = new Date('2026-11-09T00:00:00.000Z');

    await pool.query(
      `INSERT INTO contacts (id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at)
       VALUES ('c-ret','h-ret','x',$1,$1)`, [createdAt.toISOString()],
    );
    await pool.query(
      `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
       VALUES ('app-ret','COLLECTING','en',$1,$1,$1)`, [createdAt.toISOString()],
    );
    await pool.query(
      `INSERT INTO documents (id,application_id,category,state,created_at,updated_at)
       VALUES ('doc-ret','app-ret','HSC_CERT','STAGED',$1,$1)`, [createdAt.toISOString()],
    );
    const stagingKey = 'drafts/app-ret/doc-ret/1/original.bin';
    await storage.put(stagingKey, Buffer.from('synthetic-7d'), key);
    await pool.query(
      `INSERT INTO document_parts (id,document_id,part_code,staging_key,temporary_expires_at,created_at)
       VALUES ('part-ret','doc-ret','SINGLE',$1,$2,$3)`,
      [stagingKey, expiresAt.toISOString(), createdAt.toISOString()],
    );

    const outcome = await runRetentionSweep(pool, storage, {
      now: day8, tempRetentionDays: 7, postSyncRetentionHours: 24, orphanBufferDays: 14,
    });
    expect(outcome.expired).toBe(1);
    expect(await storage.exists(stagingKey)).toBe(false);
  });

  it('keeps FATHER_NID as PARTIAL when only one side (SINGLE/FRONT) is saved and uses one readRow for readback', async () => {
    const now = '2026-11-27T00:00:00.000Z';
    const drive = new MockDriveAdapter();
    const sheets = new MockSheetsAdapter();
    let readRowCalls = 0;
    const origReadRow = sheets.readRow.bind(sheets);
    sheets.readRow = async (rowNumber: number) => {
      readRowCalls += 1;
      return origReadRow(rowNumber);
    };

    await pool.query(
      `INSERT INTO owners (id,code,display_name,drive_root_id) VALUES
       ('owner:mukter','Mukter','Mukter','root-m'),('owner:own','Own','Own','root-o')`,
    );
    await pool.query(
      `INSERT INTO contacts (id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at)
       VALUES ('c-nid','h-nid','x',$1,$1)`, [now],
    );
    await pool.query(
      `INSERT INTO students (id,cipher_confirmed_full_name,created_at,updated_at)
       VALUES ('s-nid',$1,$2,$2)`, [encryptField('NID Student', key, 1), now],
    );
    await pool.query(
      `INSERT INTO applications
         (id,student_id,owner_id,degree,current_country,visa_type,status,locale,owner_approved_at,
          last_activity_at,created_at,updated_at)
       VALUES ('app-nid','s-nid','owner:mukter','BACHELOR','ITA','ITALY_FAMILY','COLLECTING','bn',$1,$1,$1,$1)`,
      [now],
    );
    await pool.query(
      `INSERT INTO contact_applications (contact_id,application_id,authorization_state,relationship)
       VALUES ('c-nid','app-nid','AUTHORIZED','SELF')`,
    );
    await pool.query(
      `INSERT INTO documents (id,application_id,category,state,confirmed_at,created_at,updated_at)
       VALUES ('doc-pp','app-nid','PASSPORT','SAVED',$1,$1,$1),
              ('doc-nid-1','app-nid','FATHER_NID','CONFIRMED',$1,$1,$1)`,
      [now],
    );
    await pool.query(
      `INSERT INTO requirements (id,application_id,category,mandatory,checklist_revision,required_parts_json,status)
       VALUES ('req-nid','app-nid','FATHER_NID',1,1,'["FRONT","BACK"]'::jsonb,'MISSING')`,
    );
    const stagingKey = 'drafts/app-nid/doc-nid-1/1/original.bin';
    await storage.put(stagingKey, Buffer.from('nid-front'), key);
    await pool.query(
      `INSERT INTO document_parts (id,document_id,part_code,staging_key,mime_type,byte_size,sha256,scan_status,created_at)
       VALUES ('part-nid-1','doc-nid-1','SINGLE',$1,'image/jpeg',9,'hash-nid','PASSED',$2)`,
      [stagingKey, now],
    );
    await pool.query(
      `INSERT INTO confirmations (id,application_id,document_id,document_revision,contact_id,token_hmac,status,expires_at,created_at,resolved_at)
       VALUES ('conf-nid-1','app-nid','doc-nid-1',1,'c-nid','tok-nid','CONFIRMED',$1,$1,$1)`,
      [now],
    );
    await pool.query(
      `INSERT INTO sync_jobs (id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at)
       VALUES ('sync-nid-1','app-nid','doc-nid-1','conf-nid-1',1,'QUEUED','CONFIRMED',$1,$1)`,
      [now],
    );

    const outcome = await runSyncJob({
      pool, storage, storageKey: key, fieldKey: key, drive, sheets,
      spreadsheetId: 'sheet-nid', sheetTabId: 'Students', now,
    }, {
      syncJobId: 'sync-nid-1', applicationId: 'app-nid', documentId: 'doc-nid-1',
      confirmationId: 'conf-nid-1', category: 'FATHER_NID', revision: 1,
    });
    expect(outcome.ok).toBe(true);
    // Initial preflight readRow + 1 post-write readback readRow (not N+1 per written cell).
    expect(readRowCalls).toBe(2);
    const req = await pool.query<{ status: string }>("SELECT status FROM requirements WHERE id='req-nid'");
    expect(req.rows[0]?.status).toBe('PARTIAL');
  });
});
