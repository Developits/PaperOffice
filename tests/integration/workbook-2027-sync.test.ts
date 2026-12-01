import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { PRODUCTION_2027_HEADERS } from '../../src/domain/workbook-2027.js';
import { runSyncJob } from '../../src/jobs/sync.js';
import { encryptField } from '../../src/security/encryption.js';
import { hmacHex } from '../../src/security/hmac.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-30T12:00:00.000Z';

beforeAll(async () => {
  pool = await migratedPool();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDomainData(pool);
  await pool.query(`INSERT INTO owners(id,code,display_name,drive_root_id) VALUES('owner:own','Own','Own','root-own')`);
});

async function seedStudentAndDoc(opts: {
  studentId: string;
  appId: string;
  docId: string;
  confId: string;
  syncId: string;
  fullName: string;
  passportNumber: string;
  category: string;
}) {
  await pool.query(`INSERT INTO contacts(id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at) VALUES($1,$2,$3,$4,$4)`,
    [`contact:${opts.studentId}`, hmacHex(key, opts.studentId), encryptField(opts.studentId, key, 1), now]);
  await pool.query(`INSERT INTO students(id,cipher_confirmed_full_name,created_at,updated_at) VALUES($1,$2,$3,$3)`,
    [opts.studentId, encryptField(opts.fullName, key, 1), now]);
  await pool.query(`INSERT INTO applications(id,student_id,owner_id,owner_approved_at,status,onboarding_version,current_country,degree,visa_type,locale,last_activity_at,created_at,updated_at)
    VALUES($1,$2,'owner:own',$3,'COLLECTING',2,'ITA','MASTER','ITALY_FAMILY','en',$3,$3,$3)`,
    [opts.appId, opts.studentId, now]);
  await pool.query(`INSERT INTO student_fields(application_id,field_key,cipher_confirmed_value,state,source_kind,revision,updated_at)
    VALUES($1,'passport_number',$2,'CONFIRMED','SHEETS_MANUAL',1,$3)`,
    [opts.appId, encryptField(opts.passportNumber, key, 1), now]);
  await pool.query(`INSERT INTO requirements(id,application_id,category,mandatory,checklist_revision,required_parts_json,status,active)
    VALUES($1,$2,'PASSPORT',1,1,'["SINGLE"]','MISSING',1),($3,$2,'HSC_CERT',1,1,'["SINGLE"]','MISSING',1)`,
    [`req:${opts.appId}:p`, opts.appId, `req:${opts.appId}:h`]);
  await pool.query(`INSERT INTO documents(id,application_id,category,state,revision,created_at,updated_at) VALUES($1,$2,$3,'CONFIRMED',1,$4,$4)`,
    [opts.docId, opts.appId, opts.category, now]);
  await pool.query(`INSERT INTO document_parts(id,document_id,part_code,staging_key,mime_type,byte_size,sha256,scan_status,created_at)
    VALUES($1,$2,'SINGLE',$3,'application/pdf',10,'sha','PASSED',$4)`,
    [`part:${opts.docId}`, opts.docId, `drafts/${opts.docId}.bin`, now]);
  await pool.query(`INSERT INTO extractions(id,document_id,revision,schema_version,status,created_at) VALUES($1,$2,1,'extract:v1','VALIDATED',$3)`,
    [`ext:${opts.docId}`, opts.docId, now]);
  await pool.query(`INSERT INTO confirmations(id,application_id,document_id,extraction_id,contact_id,token_hmac,status,expires_at,created_at)
    VALUES($1,$2,$3,$4,$5,$6,'CONFIRMED',$7,$7)`,
    [opts.confId, opts.appId, opts.docId, `ext:${opts.docId}`, `contact:${opts.studentId}`, hmacHex(key, opts.confId), now]);
  await pool.query(`INSERT INTO sync_jobs(id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at)
    VALUES($1,$2,$3,$4,1,'QUEUED','NONE',$5,$5)`,
    [opts.syncId, opts.appId, opts.docId, opts.confId, now]);
}

describe('production-2027 Information workbook sync', () => {
  it('allocates new students after existing legacy rows and updates Present/Missing Documents', async () => {
    const sheets = new MockSheetsAdapter({ schema: 'production-2027' });
    expect(sheets.headers).toEqual(PRODUCTION_2027_HEADERS);
    await sheets.updateCells(2, { 'Full name ': 'Legacy One', 'Passport Number': 'LEG001' });
    await sheets.updateCells(5, { 'Full name ': 'Legacy Two', 'Passport Number': 'LEG002' });

    const storage = new EncryptedFilesystemStorage(await mkdtemp(join(tmpdir(), 'prod2027-new-')));
    await storage.put('drafts/doc-new.bin', Buffer.from('pdf-bytes'), key);
    await seedStudentAndDoc({
      studentId: 'stu-new', appId: 'app-new', docId: 'doc-new', confId: 'conf-new', syncId: 'sync-new',
      fullName: 'NEW STUDENT', passportNumber: 'NEW999', category: 'PASSPORT',
    });

    const res = await runSyncJob({
      pool, storage, storageKey: key, fieldKey: key, drive: new MockDriveAdapter(), sheets,
      spreadsheetId: 'sheet-own', sheetTabId: 'Information', now,
    }, { syncJobId: 'sync-new', applicationId: 'app-new', documentId: 'doc-new', confirmationId: 'conf-new', category: 'PASSPORT', revision: 1 });

    expect(res.ok).toBe(true);
    expect((await pool.query('SELECT row_number FROM sheet_rows WHERE student_id=$1', ['stu-new'])).rows[0].row_number).toBe(6);
    const row6 = await sheets.readRow(6);
    expect(row6?.get('Full name ')).toBe('NEW STUDENT');
    expect(row6?.get('Passport Number')).toBe('NEW999');
    expect(row6?.get('Present Documents')).toBe('passport');
    expect(row6?.get('Missing Documents')).toBe('HSC certificate');
    expect((await sheets.readRow(2))?.get('Full name ')).toBe('Legacy One');
  });

  it('adopts legacy row by Passport Number without clobbering staff-owned or non-empty legacy cells', async () => {
    const sheets = new MockSheetsAdapter({ schema: 'production-2027' });
    await sheets.updateCells(4, {
      'Full name ': 'Legacy Staff Name',
      'Passport Number': 'p777888',
      'Assigned email': 'staff@example.invalid',
      'Money received': '500 EUR',
      'Present Documents': 'Computer Course Certificate',
    });

    const storage = new EncryptedFilesystemStorage(await mkdtemp(join(tmpdir(), 'prod2027-leg-')));
    await storage.put('drafts/doc-leg.bin', Buffer.from('pdf-bytes'), key);
    await seedStudentAndDoc({
      studentId: 'stu-leg', appId: 'app-leg', docId: 'doc-leg', confId: 'conf-leg', syncId: 'sync-leg',
      fullName: 'EXTRACTED NAME', passportNumber: 'P777888', category: 'PASSPORT',
    });

    const res = await runSyncJob({
      pool, storage, storageKey: key, fieldKey: key, drive: new MockDriveAdapter(), sheets,
      spreadsheetId: 'sheet-own', sheetTabId: 'Information', now,
    }, { syncJobId: 'sync-leg', applicationId: 'app-leg', documentId: 'doc-leg', confirmationId: 'conf-leg', category: 'PASSPORT', revision: 1 });

    expect(res.ok).toBe(true);
    expect((await pool.query('SELECT row_number FROM sheet_rows WHERE student_id=$1', ['stu-leg'])).rows[0].row_number).toBe(4);
    const row4 = await sheets.readRow(4);
    expect(row4?.get('Full name ')).toBe('Legacy Staff Name');
    expect(row4?.get('Assigned email')).toBe('staff@example.invalid');
    expect(row4?.get('Money received')).toBe('500 EUR');
    expect(row4?.get('Present Documents')).toBe('Computer Course Certificate, passport');
    expect(row4?.get('Missing Documents')).toBe('HSC certificate');
  });

  it('ignores staff-owned edits on subsequent sync and fails closed on wrong-row passport', async () => {
    const sheets = new MockSheetsAdapter({ schema: 'production-2027' });
    const storage = new EncryptedFilesystemStorage(await mkdtemp(join(tmpdir(), 'prod2027-staff-')));
    await storage.put('drafts/doc-1.bin', Buffer.from('pdf-1'), key);
    await seedStudentAndDoc({
      studentId: 'stu-s', appId: 'app-s', docId: 'doc-1', confId: 'conf-1', syncId: 'sync-1',
      fullName: 'STAFF TEST', passportNumber: 'STF123', category: 'PASSPORT',
    });

    const first = await runSyncJob({
      pool, storage, storageKey: key, fieldKey: key, drive: new MockDriveAdapter(), sheets,
      spreadsheetId: 'sheet-own', sheetTabId: 'Information', now,
    }, { syncJobId: 'sync-1', applicationId: 'app-s', documentId: 'doc-1', confirmationId: 'conf-1', category: 'PASSPORT', revision: 1 });
    expect(first.ok).toBe(true);

    // Staff updates staff-owned columns directly on the sheet.
    await sheets.updateCells(2, { 'Money received': '300 EUR', 'SOP status': 'Done' });

    // Second document (HSC_APOSTILLE) syncs without conflict and sets 12th grade legalization = 'Apostilled'.
    await storage.put('drafts/doc-2.bin', Buffer.from('pdf-2'), key);
    await pool.query(`INSERT INTO documents(id,application_id,category,state,revision,created_at,updated_at) VALUES('doc-2','app-s','HSC_APOSTILLE','CONFIRMED',1,$1,$1)`, [now]);
    await pool.query(`INSERT INTO document_parts(id,document_id,part_code,staging_key,mime_type,byte_size,sha256,scan_status,created_at) VALUES('part-2','doc-2','SINGLE','drafts/doc-2.bin','application/pdf',5,'sha2','PASSED',$1)`, [now]);
    await pool.query(`INSERT INTO extractions(id,document_id,revision,schema_version,status,created_at) VALUES('ext-2','doc-2',1,'extract:v1','VALIDATED',$1)`, [now]);
    await pool.query(`INSERT INTO confirmations(id,application_id,document_id,extraction_id,contact_id,token_hmac,status,expires_at,created_at) VALUES('conf-2','app-s','doc-2','ext-2','contact:stu-s',$1,'CONFIRMED',$2,$2)`, [hmacHex(key, 'conf-2'), now]);
    await pool.query(`INSERT INTO sync_jobs(id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at) VALUES('sync-2','app-s','doc-2','conf-2',2,'QUEUED','NONE',$1,$1)`, [now]);

    const second = await runSyncJob({
      pool, storage, storageKey: key, fieldKey: key, drive: new MockDriveAdapter(), sheets,
      spreadsheetId: 'sheet-own', sheetTabId: 'Information', now,
    }, { syncJobId: 'sync-2', applicationId: 'app-s', documentId: 'doc-2', confirmationId: 'conf-2', category: 'HSC_APOSTILLE', revision: 2 });
    expect(second.ok).toBe(true);
    const row2 = await sheets.readRow(2);
    expect(row2?.get('12th grade legalization')).toBe('Apostilled');
    expect(row2?.get('Money received')).toBe('300 EUR');
    expect(row2?.get('SOP status')).toBe('Done');

    // Wrong-row passport fails closed into REVIEW / WRONG_ROW_PASSPORT.
    await sheets.updateCells(2, { 'Passport Number': 'OTHER999' });
    await pool.query(`INSERT INTO confirmations(id,application_id,document_id,extraction_id,contact_id,token_hmac,status,expires_at,created_at) VALUES('conf-3','app-s','doc-2','ext-2','contact:stu-s',$1,'CONFIRMED',$2,$2)`, [hmacHex(key, 'conf-3'), now]);
    await pool.query(`INSERT INTO sync_jobs(id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at) VALUES('sync-3','app-s','doc-2','conf-3',3,'QUEUED','UPLOAD_VERIFIED',$1,$1)`, [now]);
    const third = await runSyncJob({
      pool, storage, storageKey: key, fieldKey: key, drive: new MockDriveAdapter(), sheets,
      spreadsheetId: 'sheet-own', sheetTabId: 'Information', now,
    }, { syncJobId: 'sync-3', applicationId: 'app-s', documentId: 'doc-2', confirmationId: 'conf-3', category: 'HSC_APOSTILLE', revision: 3 });
    expect(third).toEqual({ ok: false, reason: 'WRONG_ROW_PASSPORT', checkpoint: 'UPLOAD_VERIFIED', rowNumber: 2 });
  });
});
