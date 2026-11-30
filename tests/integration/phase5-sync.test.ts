import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { encryptField } from '../../src/security/encryption.js';
import { ensureDefaultOwners } from '../../src/repositories/records.js';
import { runSyncJob, archiveReplacement, type SyncContext } from '../../src/jobs/sync.js';

let pool: Pool;
let storage: EncryptedFilesystemStorage;
let drive: MockDriveAdapter;
let sheets: MockSheetsAdapter;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';

function ctx(): SyncContext {
  return {
    pool, storage, storageKey: key, fieldKey: key, drive, sheets,
    spreadsheetId: 'sheet-1', sheetTabId: 'Students', now,
  };
}

async function setup(): Promise<void> {
  await resetDomainData(pool);
  drive = new MockDriveAdapter();
  sheets = new MockSheetsAdapter();
  await pool.query(
    `INSERT INTO owners (id,code,display_name,drive_root_id) VALUES
     ('owner:mukter','Mukter','Mukter','root-m'),('owner:own','Own','Own','root-o')`,
  );
  await pool.query(
    `INSERT INTO contacts (id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at)
     VALUES ('c1','h1','x',$1,$1)`, [now],
  );
  await pool.query(
    `INSERT INTO students (id,cipher_confirmed_full_name,created_at,updated_at)
     VALUES ('student-1',$1,$2,$2)`, [encryptField('Example Student', key, 1), now],
  );
  await pool.query(
    `INSERT INTO applications
       (id,student_id,owner_id,degree,current_country,visa_type,status,locale,owner_approved_at,
        last_activity_at,created_at,updated_at)
     VALUES ('app-1','student-1','owner:mukter','MASTER','ITA','ITALY_FAMILY','COLLECTING','bn',$1,$1,$1,$1)`,
    [now],
  );
  await pool.query(
    `INSERT INTO contact_applications
       (contact_id,application_id,authorization_state,relationship)
     VALUES ('c1','app-1','AUTHORIZED','SELF')`,
  );
  for (const [id, category, state] of [
    ['doc-passport', 'PASSPORT', 'SAVED'], ['doc-hsc', 'HSC_CERT', 'CONFIRMED'],
  ] as const) {
    await pool.query(
      `INSERT INTO documents (id,application_id,source_message_id,category,state,confirmed_at,created_at,updated_at)
       VALUES ($1,'app-1',NULL,$2,$3,$4,$4,$4)`, [id, category, state, now],
    );
    await pool.query(
      `INSERT INTO requirements (id,application_id,category,mandatory,checklist_revision,status)
       VALUES ($1,'app-1',$2,1,1,'MISSING')`,
      [`req:${id}`, category],
    );
  }
  await pool.query(
    `INSERT INTO document_parts
       (id,document_id,part_code,staging_key,mime_type,byte_size,sha256,scan_status,created_at)
     VALUES ('part-hsc','doc-hsc','SINGLE',$1,'application/pdf',10,'hash','PASSED',$2)`,
    ['drafts/app-1/doc-hsc/1/original.bin', now],
  );
  await storage.put('drafts/app-1/doc-hsc/1/original.bin', Buffer.from('0123456789'), key);
  await pool.query(
    `INSERT INTO extractions (id,document_id,revision,schema_version,status,created_at)
     VALUES ('ext-hsc','doc-hsc',1,'extract:v1','VALIDATED',$1)`, [now],
  );
  await pool.query(
    `INSERT INTO confirmations
       (id,application_id,document_id,extraction_id,document_revision,contact_id,token_hmac,
        status,expires_at,created_at,resolved_at)
     VALUES ('conf-hsc','app-1','doc-hsc','ext-hsc',1,'c1','tok','CONFIRMED',$1,$1,$1)`, [now],
  );
  await pool.query(
    `INSERT INTO sync_jobs
       (id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at)
     VALUES ('sync-hsc','app-1','doc-hsc','conf-hsc',1,'QUEUED','CONFIRMED',$1,$1)`, [now],
  );
}

const input = {
  syncJobId: 'sync-hsc', applicationId: 'app-1', documentId: 'doc-hsc',
  confirmationId: 'conf-hsc', category: 'HSC_CERT', revision: 1,
};

beforeAll(async () => {
  pool = await migratedPool();
  storage = new EncryptedFilesystemStorage(await mkdtemp(join(tmpdir(), 'paperoffice-sync-')));
});
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await setup(); });

describe('idempotent sync saga', () => {
  it.each([
    ['PARENTS_TRC',['MOTHER'],'FATHER','PARTIAL'],
    ['PARENTS_TRC',['MOTHER'],'MOTHER','SAVED'],
    ['PARENTS_TRC',['STAFF_REVIEW_PENDING'],'SINGLE','PARTIAL'],
    ['SPONSOR_DOCUMENTS',['STAFF_DEFINED_PENDING'],'SINGLE','PARTIAL'],
    ['SPONSOR_DOCUMENTS',['SPONSOR_A','SPONSOR_B'],'SPONSOR_A','PARTIAL'],
    ['SPONSOR_DOCUMENTS',['SPONSOR_A'],'SPONSOR_A','SAVED'],
  ])('requires exact applicable parts for %s', async(category,required,part,status)=> {
    await pool.query(`UPDATE documents SET category=$1 WHERE id='doc-hsc'`,[category]);
    await pool.query(`UPDATE requirements SET category=$1,required_parts_json=$2 WHERE id='req:doc-hsc'`,[category,JSON.stringify(required)]);
    await pool.query(`UPDATE document_parts SET part_code=$1 WHERE id='part-hsc'`,[part]);
    expect((await runSyncJob(ctx(),{...input,category:category as string})).ok).toBe(true);
    expect((await pool.query(`SELECT status FROM requirements WHERE id='req:doc-hsc'`)).rows[0].status).toBe(status);
  });
  it('reuses an authorized legacy folder receipt after residence or degree changes',async()=> {
    drive.folders.set('Mukter/ITA/student-1','legacy-folder');
    await pool.query(`INSERT INTO drive_folders(id,folder_key,owner_id,country_code,student_id,parent_drive_id,drive_id,state,updated_at) VALUES('folder:student-1','Mukter/ITA/student-1','owner:mukter','ITA','student-1','root-m','legacy-folder','CREATED',$1)`,[now]);
    await pool.query(`UPDATE applications SET onboarding_version=2,onboarding_step='READY',current_country='DEU',degree='BACHELOR' WHERE id='app-1'`);
    expect((await runSyncJob(ctx(),input)).ok).toBe(true);
    expect(drive.folders.size).toBe(1);
    expect([...drive.files.values()][0]?.parentId).toBe('legacy-folder');
  });
  it('writes Drive and one Sheets row, then is a no-op on replay', async () => {
    const first = await runSyncJob(ctx(), input);
    expect(first.ok).toBe(true);
    expect(drive.folders.size).toBe(1);
    expect(drive.files.size).toBe(1);
    expect(sheets.rows.size).toBe(1);
    const doc = await pool.query<{ state: string }>("SELECT state FROM documents WHERE id='doc-hsc'");
    expect(doc.rows[0]?.state).toBe('SAVED');

    const second = await runSyncJob(ctx(), input);
    expect(second.ok).toBe(true);
    expect(drive.files.size).toBe(1);
    expect(sheets.rows.size).toBe(1);
  });

  it('keeps configured roots exact when startup receives no replacement mapping', async () => {
    await ensureDefaultOwners(pool, { mukter: '', own: '' });
    expect((await pool.query("SELECT drive_root_id FROM owners WHERE id='owner:mukter'")).rows[0]?.drive_root_id).toBe('root-m');
  });

  it.each(['unapproved', 'inactive', 'unknown', 'empty-root', 'shared-root', 'wrong-sheet', 'wrong-tab', 'wrong-folder'])('denies %s routing before any external call', async (scenario) => {
    if (scenario === 'unapproved') await pool.query("UPDATE applications SET owner_approved_at=NULL");
    if (scenario === 'inactive') await pool.query("UPDATE owners SET active=0 WHERE id='owner:mukter'");
    if (scenario === 'unknown') await pool.query("UPDATE owners SET code='Unknown' WHERE id='owner:mukter'");
    if (scenario === 'empty-root') await pool.query("UPDATE owners SET drive_root_id='' WHERE id='owner:mukter'");
    if (scenario === 'shared-root') await pool.query("UPDATE owners SET drive_root_id='root-m' WHERE id='owner:own'");
    if (scenario === 'wrong-sheet') await pool.query(`INSERT INTO sheet_rows
      (student_id,spreadsheet_id,sheet_tab_id,row_number,last_verified_revision,state,updated_at)
      VALUES ('student-1','SYNTHETIC_OTHER_DESTINATION','Students',2,1,'WRITTEN',$1)`, [now]);
    if (scenario === 'wrong-tab') await pool.query(`INSERT INTO sheet_rows
      (student_id,spreadsheet_id,sheet_tab_id,row_number,last_verified_revision,state,updated_at)
      VALUES ('student-1','sheet-1','SYNTHETIC_OTHER_TAB',2,1,'WRITTEN',$1)`, [now]);
    if (scenario === 'wrong-folder') await pool.query(`INSERT INTO drive_folders
      (id,folder_key,owner_id,country_code,student_id,parent_drive_id,drive_id,state,updated_at)
      VALUES ('synthetic-folder','Own/ITA/student-1','owner:own','ITA','student-1','root-o','synthetic-wrong','CREATED',$1)`, [now]);
    const forbidden = async (): Promise<never> => { throw new Error('EXTERNAL_CALL_BEFORE_ROUTE_CHECK'); };
    const result = await runSyncJob({ ...ctx(), drive: { resolveFolder: forbidden, generateId: forbidden,
      upload: forbidden, get: forbidden, archive: forbidden }, sheets: { headers: sheets.headers,
      readRow: forbidden, updateCells: forbidden, readBack: forbidden } }, input);
    expect(result).toMatchObject({ ok: false, reason: 'PRECONDITION_FAILED' });
    expect((await pool.query("SELECT state FROM sync_jobs WHERE id='sync-hsc'")).rows[0]?.state).toBe('REVIEW');
  });

  it('retries only the Sheets step after a Sheets failure', async () => {
    sheets.failWrite = true;
    const failed = await runSyncJob(ctx(), input);
    expect(failed.ok).toBe(false);
    expect(drive.files.size).toBe(1);
    const checkpoint = await pool.query<{ checkpoint: string }>(
      "SELECT checkpoint FROM sync_jobs WHERE id='sync-hsc'",
    );
    expect(checkpoint.rows[0]?.checkpoint).toBe('UPLOAD_VERIFIED');

    sheets.failWrite = false;
    expect((await runSyncJob(ctx(), input)).ok).toBe(true);
    expect(drive.files.size).toBe(1);
    expect(sheets.rows.size).toBe(1);
  });

  it('stops for review on a protected-sheet conflict without overwriting', async () => {
    sheets.rows.set(2, new Map([['Student UUID', 'different-student']]));
    const result = await runSyncJob(ctx(), input);
    expect(result).toMatchObject({ ok: false, reason: 'WRONG_ROW_UUID' });
    expect(sheets.rows.get(2)?.get('Student UUID')).toBe('different-student');
  });

  it('archives a replaced binary before switching active references', async () => {
    expect((await runSyncJob(ctx(), input)).ok).toBe(true);
    const fileId = [...drive.files.keys()][0]!;
    await archiveReplacement(ctx(), { oldFileId: fileId, archiveKey: 'archive/v2' });
    expect(drive.archived.get(fileId)?.name).toContain('archive/v2');
    expect(drive.files.has(fileId)).toBe(true);
  });
});
