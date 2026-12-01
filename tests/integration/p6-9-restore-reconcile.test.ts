import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { dispatchOutbox } from '../../src/jobs/outbox.js';
import { encryptField } from '../../src/security/encryption.js';
import { encryptBackupBytes } from '../../src/runtime/backup.js';
import {
  reconcileRestoredCheckpoint,
  verifyEncryptedBackupBuffer,
} from '../../src/runtime/restore-reconcile.js';

let pool: Pool;

beforeAll(async () => {
  pool = await migratedPool();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDomainData(pool);
});

describe('P6.9 / T46 — encrypted backup verification, outbox pause and restore receipt reconciliation', () => {
  it('verifies encrypted POBK1 backups and rejects tampered bytes or wrong keys', () => {
    const key = randomBytes(32);
    const sql = '-- PostgreSQL database dump\nCREATE TABLE applications (id text);\n';
    const enc = encryptBackupBytes(Buffer.from(sql, 'utf8'), key);

    const ok = verifyEncryptedBackupBuffer(enc, key);
    expect(ok.sqlBytes).toBe(Buffer.byteLength(sql, 'utf8'));

    const tampered = Buffer.from(enc);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    expect(() => verifyEncryptedBackupBuffer(tampered, key)).toThrow();
    expect(() => verifyEncryptedBackupBuffer(enc, randomBytes(32))).toThrow();
    expect(() => verifyEncryptedBackupBuffer(Buffer.from('BADHEADER1234567890'), key))
      .toThrow('INVALID_BACKUP_HEADER');
    const nonSql = encryptBackupBytes(Buffer.from('hello world not sql', 'utf8'), key);
    expect(() => verifyEncryptedBackupBuffer(nonSql, key)).toThrow('BACKUP_SQL_VERIFICATION_FAILED');
  });

  it('suppresses queued student outbound messages while an application is paused and resumes once unpaused', async () => {
    const key = randomBytes(32);
    const now = new Date('2026-11-30T11:00:00.000Z');
    await pool.query(
      `INSERT INTO contacts (id, wa_lookup_hmac, cipher_wa_address, last_inbound_at, created_at, updated_at)
       VALUES ('c-pause', 'hmac-pause', $1, $2, $2, $2)`,
      [encryptField('8801700000001', key, 1), now],
    );
    await pool.query(
      `INSERT INTO applications (id, status, locale, paused, paused_reason, last_activity_at, created_at, updated_at)
       VALUES ('app-pause', 'COLLECTING', 'en', 1, 'RESTORE_RECONCILIATION_PENDING', $1, $1, $1)`,
      [now],
    );
    await pool.query(
      `INSERT INTO outbox (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
         cipher_minimal_payload, state, created_at, updated_at)
       VALUES ('out-pause', 'idem-pause', 'c-pause', 'app-pause', 'SYNC_ACK', 'STUDENT', $1, 'QUEUED', $2, $2)`,
      [encryptField('Saved!', key, 1), now],
    );

    const gateway = new RecordingWhatsappGateway();
    const first = await dispatchOutbox(pool, gateway, {
      fieldKey: key, approvedTemplates: [], serviceWindowHours: 24, now,
    });
    expect(first.sent).toBe(0);
    expect(first.suppressed).toBe(1);
    expect(gateway.sent).toHaveLength(0);

    await pool.query(`UPDATE applications SET paused=0, paused_reason=NULL WHERE id='app-pause'`);
    const second = await dispatchOutbox(pool, gateway, {
      fieldKey: key, approvedTemplates: [], serviceWindowHours: 24, now,
    });
    expect(second.sent).toBe(1);
    expect(gateway.sent).toHaveLength(1);
  });

  it('pauses dispatch, reconciles newer Drive/Sheets receipts without duplicates, marks missing originals NEEDS_REUPLOAD, and preserves staff pauses', async () => {
    const key = randomBytes(32);
    const root = await mkdtemp(join(tmpdir(), 'po-t46-'));
    const storage = new EncryptedFilesystemStorage(root);
    const drive = new MockDriveAdapter();
    const sheets = new MockSheetsAdapter();
    const nowIso = '2026-11-30T11:00:00.000Z';

    const folderId = await drive.resolveFolder('Own/ITA/stu-t46', 'root-own');
    await drive.upload(folderId, 'Example Student', 'root-own', 0);
    await drive.upload('drv-pass-1', 'Example Student - Passport.pdf', folderId, 128);
    await drive.upload('drv-hsc-1', 'Example Student - 12th Grade Transcript.pdf', folderId, 256);

    await sheets.updateCells(2, {
      'Student UUID': 'stu-t46',
      'Profile Revision': '2',
      Owner: 'Own',
      'Current Country': 'ITA',
      'Full Name': 'Example Student',
      'Drive Folder URL': `https://drive.google.com/drive/folders/${folderId}`,
      'Passport URL': 'https://drive.google.com/file/d/drv-pass-1/view',
      'HSC Transcript URL': 'https://drive.google.com/file/d/drv-hsc-1/view',
    });

    await pool.query(
      `INSERT INTO owners (id, code, display_name, drive_root_id, active)
       VALUES ('owner:own', 'Own', 'Own', 'root-own', 1) ON CONFLICT (id) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO contacts (id, wa_lookup_hmac, cipher_wa_address, last_inbound_at, created_at, updated_at)
       VALUES ('c-t46', 'hmac-t46', $1, $2, $2, $2)`,
      [encryptField('8801700000046', key, 1), nowIso],
    );
    await pool.query(
      `INSERT INTO students (id, cipher_confirmed_full_name, profile_revision, created_at, updated_at)
       VALUES ('stu-t46', $1, 1, $2, $2)`,
      [encryptField('Example Student', key, 1), nowIso],
    );
    await pool.query(
      `INSERT INTO applications (id, student_id, owner_id, current_country, status, locale, paused,
         owner_approved_at, last_activity_at, created_at, updated_at)
       VALUES ('app-t46', 'stu-t46', 'owner:own', 'ITA', 'COLLECTING', 'en', 0, $1, $1, $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO applications (id, status, locale, paused, paused_reason, last_activity_at, created_at, updated_at)
       VALUES ('app-staff-paused', 'COLLECTING', 'en', 1, 'STAFF_TAKEOVER', $1, $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO requirements (id, application_id, category, mandatory, checklist_revision, required_parts_json, active, status)
       VALUES ('req-hsc', 'app-t46', 'HSC_TRANSCRIPT', 1, 1, '["SINGLE"]'::jsonb, 1, 'PENDING'),
              ('req-ssc', 'app-t46', 'SSC_CERT', 1, 1, '["SINGLE"]'::jsonb, 1, 'PENDING')`,
    );
    await pool.query(
      `INSERT INTO documents (id, application_id, category, state, created_at, updated_at)
       VALUES ('doc-pass', 'app-t46', 'PASSPORT', 'SAVED', $1, $1),
              ('doc-hsc', 'app-t46', 'HSC_TRANSCRIPT', 'CONFIRMED', $1, $1),
              ('doc-ssc-missing', 'app-t46', 'SSC_CERT', 'STAGED', $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO document_parts (id, document_id, part_code, staging_key, drive_file_id, created_at)
       VALUES ('part-pass', 'doc-pass', 'SINGLE', NULL, 'drv-pass-1', $1),
              ('part-hsc', 'doc-hsc', 'SINGLE', 'drafts/app-t46/doc-hsc/1/orig.pdf', NULL, $1),
              ('part-ssc', 'doc-ssc-missing', 'SINGLE', 'drafts/app-t46/doc-ssc-missing/1/orig.pdf', NULL, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO confirmations (id, application_id, document_id, contact_id, token_hmac, status, expires_at, created_at)
       VALUES ('conf-hsc', 'app-t46', 'doc-hsc', 'c-t46', 'tok-hsc', 'CONFIRMED', $1, $1),
              ('conf-ssc', 'app-t46', 'doc-ssc-missing', 'c-t46', 'tok-ssc', 'OPEN', $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO sync_jobs (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
       VALUES ('sync-hsc', 'app-t46', 'doc-hsc', 'conf-hsc', 2, 'QUEUED', 'CONFIRMED', $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO outbox (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
         cipher_minimal_payload, state, created_at, updated_at)
       VALUES ('out-t46', 'idem-t46', 'c-t46', 'app-t46', 'SYNC_ACK', 'STUDENT', $1, 'QUEUED', $2, $2)`,
      [encryptField('Do not send before reconcile', key, 1), nowIso],
    );

    const report = await reconcileRestoredCheckpoint({
      pool,
      storage,
      drive,
      sheets,
      fieldKey: key,
      spreadsheetId: 'sheet-own',
      sheetTabId: 'Students',
      now: nowIso,
      resumeIfClean: false,
    });

    expect(report.pausedApplications).toContain('app-t46');
    expect(report.reconciledSheetRows).toBe(1);
    expect(report.reconciledDriveFolders).toBe(1);
    expect(report.reconciledSyncJobs).toBe(1);
    expect(report.missingOriginals).toEqual(['doc-ssc-missing']);

    const gw = new RecordingWhatsappGateway();
    const sentWhilePaused = await dispatchOutbox(pool, gw, {
      fieldKey: key, approvedTemplates: [], serviceWindowHours: 24, now: new Date(nowIso),
    });
    expect(sentWhilePaused.sent).toBe(0);
    expect(gw.sent).toHaveLength(0);

    const sheetRow = (await pool.query(`SELECT row_number, last_verified_revision, state FROM sheet_rows WHERE student_id='stu-t46'`)).rows[0];
    expect(sheetRow).toEqual({ row_number: 2, last_verified_revision: 2, state: 'WRITTEN' });
    const counter = (await pool.query(`SELECT next_row FROM sheet_counters WHERE spreadsheet_id='sheet-own' AND sheet_tab_id='Students'`)).rows[0];
    expect(counter.next_row).toBe(3);
    const folderRow = (await pool.query(`SELECT drive_id, state FROM drive_folders WHERE student_id='stu-t46'`)).rows[0];
    expect(folderRow).toEqual({ drive_id: folderId, state: 'CREATED' });

    const hscDoc = (await pool.query(`SELECT state FROM documents WHERE id='doc-hsc'`)).rows[0];
    expect(hscDoc.state).toBe('SAVED');
    const hscPart = (await pool.query(`SELECT drive_file_id FROM document_parts WHERE document_id='doc-hsc'`)).rows[0];
    expect(hscPart.drive_file_id).toBe('drv-hsc-1');
    const hscReq = (await pool.query(`SELECT status FROM requirements WHERE id='req-hsc'`)).rows[0];
    expect(hscReq.status).toBe('SAVED');
    const syncJob = (await pool.query(`SELECT state, checkpoint FROM sync_jobs WHERE id='sync-hsc'`)).rows[0];
    expect(syncJob).toEqual({ state: 'SUCCEEDED', checkpoint: 'RESTORE_RECONCILED' });

    const sscDoc = (await pool.query(`SELECT state FROM documents WHERE id='doc-ssc-missing'`)).rows[0];
    expect(sscDoc.state).toBe('NEEDS_REUPLOAD');
    const sscPart = (await pool.query(`SELECT staging_key FROM document_parts WHERE document_id='doc-ssc-missing'`)).rows[0];
    expect(sscPart.staging_key).toBeNull();
    const sscConf = (await pool.query(`SELECT status FROM confirmations WHERE id='conf-ssc'`)).rows[0];
    expect(sscConf.status).toBe('EXPIRED');
    const passDoc = (await pool.query(`SELECT state FROM documents WHERE id='doc-pass'`)).rows[0];
    expect(passDoc.state).toBe('SAVED');

    const resumed = await reconcileRestoredCheckpoint({
      pool,
      storage,
      drive,
      sheets,
      fieldKey: key,
      spreadsheetId: 'sheet-own',
      sheetTabId: 'Students',
      now: nowIso,
      resumeIfClean: true,
    });
    expect(resumed.resumedApplications).toContain('app-t46');
    expect(resumed.resumedApplications).not.toContain('app-staff-paused');
    const staffApp = (await pool.query(`SELECT paused, paused_reason FROM applications WHERE id='app-staff-paused'`)).rows[0];
    expect(staffApp).toEqual({ paused: 1, paused_reason: 'STAFF_TAKEOVER' });
  });

  it('blocks auto-resume when an unresolved sync_job has missing staged original bytes', async () => {
    const key = randomBytes(32);
    const root = await mkdtemp(join(tmpdir(), 'po-t46-blk-'));
    const storage = new EncryptedFilesystemStorage(root);
    const drive = new MockDriveAdapter();
    const sheets = new MockSheetsAdapter();
    const nowIso = '2026-11-30T11:00:00.000Z';

    await pool.query(
      `INSERT INTO owners (id, code, display_name, drive_root_id, active)
       VALUES ('owner:own', 'Own', 'Own', 'root-own', 1) ON CONFLICT (id) DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO contacts (id, wa_lookup_hmac, cipher_wa_address, last_inbound_at, created_at, updated_at)
       VALUES ('c-blk', 'hmac-blk', $1, $2, $2, $2)`,
      [encryptField('8801700000099', key, 1), nowIso],
    );
    await pool.query(
      `INSERT INTO students (id, cipher_confirmed_full_name, profile_revision, created_at, updated_at)
       VALUES ('stu-blk', $1, 1, $2, $2)`,
      [encryptField('Blocked Student', key, 1), nowIso],
    );
    await pool.query(
      `INSERT INTO applications (id, student_id, owner_id, current_country, status, locale, paused,
         owner_approved_at, last_activity_at, created_at, updated_at)
       VALUES ('app-blk', 'stu-blk', 'owner:own', 'ITA', 'COLLECTING', 'en', 0, $1, $1, $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO documents (id, application_id, category, state, created_at, updated_at)
       VALUES ('doc-blk', 'app-blk', 'HSC_CERT', 'CONFIRMED', $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO document_parts (id, document_id, part_code, staging_key, created_at)
       VALUES ('part-blk', 'doc-blk', 'SINGLE', 'drafts/app-blk/doc-blk/1/orig.pdf', $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO confirmations (id, application_id, document_id, contact_id, token_hmac, status, expires_at, created_at)
       VALUES ('conf-blk', 'app-blk', 'doc-blk', 'c-blk', 'tok-blk', 'CONFIRMED', $1, $1)`,
      [nowIso],
    );
    await pool.query(
      `INSERT INTO sync_jobs (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
       VALUES ('sync-blk', 'app-blk', 'doc-blk', 'conf-blk', 2, 'QUEUED', 'CONFIRMED', $1, $1)`,
      [nowIso],
    );

    const report = await reconcileRestoredCheckpoint({
      pool,
      storage,
      drive,
      sheets,
      fieldKey: key,
      spreadsheetId: 'sheet-own',
      sheetTabId: 'Students',
      now: nowIso,
      resumeIfClean: true,
    });

    expect(report.blockedApplications).toContain('app-blk');
    expect(report.resumedApplications).not.toContain('app-blk');
    expect(report.missingOriginals).toContain('doc-blk');

    const app = (await pool.query(`SELECT paused, paused_reason FROM applications WHERE id='app-blk'`)).rows[0];
    expect(app).toEqual({ paused: 1, paused_reason: 'RESTORE_RECONCILIATION_PENDING' });
    const syncJob = (await pool.query(`SELECT state, checkpoint FROM sync_jobs WHERE id='sync-blk'`)).rows[0];
    expect(syncJob).toEqual({ state: 'REVIEW', checkpoint: 'MISSING_STAGED_ORIGINAL' });
  });
});
