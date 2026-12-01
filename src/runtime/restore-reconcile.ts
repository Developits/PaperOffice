import { createDecipheriv, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { DrivePort, SheetsPort } from '../adapters/google-port.js';
import { documentUrlHeader } from '../adapters/google.mock.js';
import type { StagingStorage } from '../adapters/storage.js';
import type { RequirementStatus } from '../domain/enums.js';
import { ownerForCode } from '../domain/owners.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import { encryptField } from '../security/encryption.js';
import type { OwnerSheets } from './owner-sheets.js';

export interface VerifiedBackupSummary {
  readonly sqlBytes: number;
  readonly sql: string;
}

export function verifyEncryptedBackupBuffer(raw: Buffer, key: Buffer): VerifiedBackupSummary {
  if (raw.length < 33 || raw.subarray(0, 5).toString('ascii') !== 'POBK1') {
    throw new Error('INVALID_BACKUP_HEADER');
  }
  const iv = raw.subarray(5, 17);
  const tag = raw.subarray(17, 33);
  const ciphertext = raw.subarray(33);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const sql = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  if (!sql.includes('CREATE TABLE') && !sql.includes('PostgreSQL database dump')) {
    throw new Error('BACKUP_SQL_VERIFICATION_FAILED');
  }
  return { sqlBytes: Buffer.byteLength(sql, 'utf8'), sql };
}

export interface RestoreReconcileContext {
  readonly pool: Pool;
  readonly storage: StagingStorage;
  readonly drive: DrivePort;
  readonly sheets: SheetsPort;
  readonly ownerSheets?: OwnerSheets;
  readonly fieldKey: Buffer;
  readonly spreadsheetId: string;
  readonly sheetTabId: string;
  readonly now: string;
  readonly resumeIfClean?: boolean;
}

export interface RestoreReconcileReport {
  readonly pausedApplications: string[];
  readonly reconciledSheetRows: number;
  readonly reconciledDriveFolders: number;
  readonly reconciledSyncJobs: number;
  readonly missingOriginals: string[];
  readonly blockedApplications: string[];
  readonly resumedApplications: string[];
}

function extractFolderId(url: string | undefined): string | null {
  if (!url) return null;
  const match = /\/drive\/folders\/([^/?#\s]+)/.exec(url);
  return match?.[1] ?? null;
}

function extractDriveFileIds(cell: string | undefined): string[] {
  if (!cell) return [];
  const ids: string[] = [];
  for (const match of cell.matchAll(/\/file\/d\/([^/?#\s]+)/g)) {
    if (match[1]) ids.push(match[1]);
  }
  return ids;
}

export async function reconcileRestoredCheckpoint(ctx: RestoreReconcileContext): Promise<RestoreReconcileReport> {
  const pausedApplications = await withTransaction(ctx.pool, async (client) => {
    const res = await client.query<{ id: string }>(
      `UPDATE applications
       SET paused=1, paused_reason='RESTORE_RECONCILIATION_PENDING', revision=revision+1, updated_at=$1
       WHERE status <> 'ARCHIVED' AND paused=0
       RETURNING id`,
      [ctx.now],
    );
    return res.rows.map((r) => r.id);
  });

  let reconciledSheetRows = 0;
  let reconciledDriveFolders = 0;
  let reconciledSyncJobs = 0;
  const missingOriginals: string[] = [];
  const blockedSet = new Set<string>();
  const touchedApps = new Set<string>(pausedApplications);

  const apps = await ctx.pool.query<{
    id: string;
    student_id: string;
    owner_id: string;
    current_country: string | null;
    owner_code: string;
    drive_root_id: string;
  }>(
    `SELECT a.id, a.student_id, a.owner_id, a.current_country,
            o.code AS owner_code, o.drive_root_id
     FROM applications a
     JOIN owners o ON o.id = a.owner_id
     WHERE a.status <> 'ARCHIVED' AND a.student_id IS NOT NULL AND a.owner_id IS NOT NULL`,
  );

  for (const app of apps.rows) {
    const ownerCode = ownerForCode(app.owner_code);
    const dest = ownerCode && ctx.ownerSheets
      ? ctx.ownerSheets[ownerCode]
      : { sheets: ctx.sheets, spreadsheetId: ctx.spreadsheetId, sheetTabId: ctx.sheetTabId };

    const existingRowRec = await queryOne<{ row_number: number }>(
      ctx.pool,
      'SELECT row_number FROM sheet_rows WHERE student_id=$1',
      [app.student_id],
    );
    const foundRowNum = dest.sheets.findRowByUuid
      ? await dest.sheets.findRowByUuid(app.student_id)
      : existingRowRec?.row_number ?? null;

    let sheetRow: Map<string, string> | null = null;
    let sheetRev = 0;

    if (foundRowNum !== null) {
      const candidate = await dest.sheets.readRow(foundRowNum);
      if (candidate && candidate.get('Student UUID') === app.student_id) {
        sheetRow = candidate;
        sheetRev = Math.max(0, Number.parseInt(candidate.get('Profile Revision') ?? '0', 10) || 0);
        const projection = Object.fromEntries(candidate.entries());
        const cipherProj = encryptField(JSON.stringify(projection), ctx.fieldKey, 1);

        await withTransaction(ctx.pool, async (client) => {
          await client.query(
            `INSERT INTO sheet_rows
               (student_id, spreadsheet_id, sheet_tab_id, row_number, last_verified_revision,
                cipher_last_verified_projection, last_reconciled_at, state, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'WRITTEN',$7)
             ON CONFLICT (student_id) DO UPDATE SET
               row_number=EXCLUDED.row_number,
               last_verified_revision=GREATEST(sheet_rows.last_verified_revision, EXCLUDED.last_verified_revision),
               cipher_last_verified_projection=EXCLUDED.cipher_last_verified_projection,
               last_reconciled_at=EXCLUDED.last_reconciled_at,
               state='WRITTEN',
               updated_at=EXCLUDED.updated_at`,
            [app.student_id, dest.spreadsheetId, dest.sheetTabId, foundRowNum, sheetRev, cipherProj, ctx.now],
          );
          await client.query(
            `INSERT INTO sheet_counters (spreadsheet_id, sheet_tab_id, next_row)
             VALUES ($1,$2,$3)
             ON CONFLICT (spreadsheet_id, sheet_tab_id) DO UPDATE SET
               next_row=GREATEST(sheet_counters.next_row, EXCLUDED.next_row)`,
            [dest.spreadsheetId, dest.sheetTabId, foundRowNum + 1],
          );
        });
        reconciledSheetRows += 1;
        touchedApps.add(app.id);

        const folderId = extractFolderId(candidate.get('Drive Folder URL'));
        if (folderId !== null && (await ctx.drive.get(folderId)) !== null) {
          await withTransaction(ctx.pool, async (client) => {
            const existingFolder = await queryOne<{ id: string }>(
              client,
              'SELECT id FROM drive_folders WHERE student_id=$1 ORDER BY updated_at DESC LIMIT 1',
              [app.student_id],
            );
            if (existingFolder) {
              await client.query(
                `UPDATE drive_folders SET drive_id=$2, state='CREATED', updated_at=$3 WHERE id=$1`,
                [existingFolder.id, folderId, ctx.now],
              );
            } else {
              const folderKey = `${app.owner_code}/${app.current_country ?? 'ITA'}/${app.student_id}`;
              await client.query(
                `INSERT INTO drive_folders
                   (id, folder_key, owner_id, country_code, student_id, parent_drive_id, drive_id, state, updated_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'CREATED',$8)
                 ON CONFLICT (folder_key) DO UPDATE SET
                   drive_id=EXCLUDED.drive_id, state='CREATED', updated_at=EXCLUDED.updated_at`,
                [`folder:${app.student_id}`, folderKey, app.owner_id, app.current_country,
                  app.student_id, app.drive_root_id, folderId, ctx.now],
              );
            }
          });
          reconciledDriveFolders += 1;
        }
      }
    }

    const syncJobs = await ctx.pool.query<{
      id: string; document_id: string | null; target_revision: number;
    }>(
      `SELECT id, document_id, target_revision FROM sync_jobs
       WHERE application_id=$1 AND state IN ('QUEUED','RUNNING','RETRY')
       ORDER BY created_at`,
      [app.id],
    );

    for (const sj of syncJobs.rows) {
      if (sj.document_id === null) continue;
      const doc = await queryOne<{ category: string | null }>(
        ctx.pool,
        'SELECT category FROM documents WHERE id=$1',
        [sj.document_id],
      );
      const part = await queryOne<{ part_code: string; staging_key: string | null; drive_file_id: string | null }>(
        ctx.pool,
        'SELECT part_code, staging_key, drive_file_id FROM document_parts WHERE document_id=$1 ORDER BY created_at LIMIT 1',
        [sj.document_id],
      );
      const category = doc?.category ?? null;

      let verifiedFileId: string | null = null;
      if (sheetRow !== null && sheetRev >= sj.target_revision && category !== null) {
        const candidateIds = extractDriveFileIds(sheetRow.get(documentUrlHeader(category)));
        for (const fid of candidateIds) {
          if ((await ctx.drive.get(fid)) !== null) {
            verifiedFileId = fid;
            break;
          }
        }
      }

      if (verifiedFileId !== null && part !== null && category !== null) {
        await withTransaction(ctx.pool, async (client) => {
          await client.query(
            `UPDATE document_parts SET drive_file_id=$2 WHERE document_id=$1 AND part_code=$3`,
            [sj.document_id, verifiedFileId, part.part_code],
          );
          await client.query(
            `UPDATE documents SET state='SAVED', saved_at=$2, updated_at=$2 WHERE id=$1`,
            [sj.document_id, ctx.now],
          );
          const req = await queryOne<{ id: string; required_parts_json: string[] }>(
            client,
            'SELECT id, required_parts_json FROM requirements WHERE application_id=$1 AND category=$2 AND active=1',
            [app.id, category],
          );
          if (req !== null) {
            const requiredParts = Array.isArray(req.required_parts_json) ? req.required_parts_json : [];
            let nextStatus: RequirementStatus = 'SAVED';
            if (requiredParts.length > 0) {
              const savedParts = await client.query<{ part_code: string }>(
                `SELECT DISTINCT dp.part_code
                 FROM document_parts dp
                 JOIN documents d ON d.id = dp.document_id
                 WHERE d.application_id=$1 AND d.category=$2 AND d.state='SAVED'`,
                [app.id, category],
              );
              const have = new Set(savedParts.rows.map((p) => p.part_code.toUpperCase()));
              const allPresent = requiredParts.every((p) => !p.startsWith('STAFF_') && have.has(p.toUpperCase()));
              nextStatus = allPresent ? 'SAVED' : 'PARTIAL';
            }
            await client.query('UPDATE requirements SET status=$2 WHERE id=$1', [req.id, nextStatus]);
          }
          await client.query(
            `UPDATE sync_jobs SET state='SUCCEEDED', checkpoint='RESTORE_RECONCILED',
               lease_token=NULL, lease_until=NULL, updated_at=$2
             WHERE id=$1`,
            [sj.id, ctx.now],
          );
        });
        reconciledSyncJobs += 1;
        touchedApps.add(app.id);
      } else if (part?.staging_key && !(await ctx.storage.exists(part.staging_key))) {
        await withTransaction(ctx.pool, async (client) => {
          await client.query(
            `UPDATE documents SET state='NEEDS_REUPLOAD', updated_at=$2 WHERE id=$1`,
            [sj.document_id, ctx.now],
          );
          await client.query(
            `UPDATE document_parts SET staging_key=NULL WHERE document_id=$1 AND part_code=$2`,
            [sj.document_id, part.part_code],
          );
          await client.query(
            `UPDATE confirmations SET status='EXPIRED', resolved_at=$2
             WHERE document_id=$1 AND status='OPEN'`,
            [sj.document_id, ctx.now],
          );
          await client.query(
            `UPDATE sync_jobs SET state='REVIEW', checkpoint='MISSING_STAGED_ORIGINAL',
               lease_token=NULL, lease_until=NULL, updated_at=$2
             WHERE id=$1`,
            [sj.id, ctx.now],
          );
        });
        missingOriginals.push(sj.document_id);
        blockedSet.add(app.id);
        touchedApps.add(app.id);
      }
    }
  }

  // Sweep remaining non-saved staged documents whose encrypted bytes are missing on disk.
  const staged = await ctx.pool.query<{
    document_id: string; application_id: string; part_code: string; staging_key: string;
  }>(
    `SELECT d.id AS document_id, d.application_id, dp.part_code, dp.staging_key
     FROM documents d
     JOIN document_parts dp ON dp.document_id = d.id
     WHERE d.state IN ('STAGED','VALIDATED','EXTRACTING','AWAITING_CONFIRMATION','CONFIRMED','RETRYABLE_ERROR','DEFERRED')
       AND dp.staging_key IS NOT NULL`,
  );
  for (const row of staged.rows) {
    if (await ctx.storage.exists(row.staging_key)) continue;
    await withTransaction(ctx.pool, async (client) => {
      await client.query(
        `UPDATE documents SET state='NEEDS_REUPLOAD', updated_at=$2 WHERE id=$1`,
        [row.document_id, ctx.now],
      );
      await client.query(
        `UPDATE document_parts SET staging_key=NULL WHERE document_id=$1 AND part_code=$2`,
        [row.document_id, row.part_code],
      );
      await client.query(
        `UPDATE confirmations SET status='EXPIRED', resolved_at=$2
         WHERE document_id=$1 AND status='OPEN'`,
        [row.document_id, ctx.now],
      );
    });
    if (!missingOriginals.includes(row.document_id)) missingOriginals.push(row.document_id);
    touchedApps.add(row.application_id);
  }

  for (const appId of touchedApps) {
    await ctx.pool.query(
      `INSERT INTO audit_events (id, application_id, actor_kind, action, object_id, result_code, event_at)
       VALUES ($1,$2,'STAFF','RESTORE_RECONCILED',$2,'OK',$3)`,
      [`audit:restore:${randomUUID()}`, appId, ctx.now],
    );
  }

  const resumedApplications: string[] = [];
  if (ctx.resumeIfClean === true) {
    const candidates = await ctx.pool.query<{ id: string; student_id: string | null }>(
      `SELECT id, student_id FROM applications
       WHERE paused=1 AND paused_reason='RESTORE_RECONCILIATION_PENDING' AND status <> 'ARCHIVED'`,
    );
    for (const cand of candidates.rows) {
      if (blockedSet.has(cand.id)) continue;
      const unresolvedSync = await queryOne<{ cnt: string }>(
        ctx.pool,
        `SELECT count(*)::text AS cnt FROM sync_jobs WHERE application_id=$1 AND state IN ('REVIEW','RUNNING')`,
        [cand.id],
      );
      if (Number(unresolvedSync?.cnt ?? 0) > 0) continue;
      if (cand.student_id !== null) {
        const openConflict = await queryOne<{ cnt: string }>(
          ctx.pool,
          `SELECT count(*)::text AS cnt FROM sheet_edit_conflicts WHERE student_id=$1 AND state='OPEN'`,
          [cand.student_id],
        );
        if (Number(openConflict?.cnt ?? 0) > 0) continue;
      }
      await ctx.pool.query(
        `UPDATE applications SET paused=0, paused_reason=NULL, revision=revision+1, updated_at=$2
         WHERE id=$1 AND paused=1 AND paused_reason='RESTORE_RECONCILIATION_PENDING'`,
        [cand.id, ctx.now],
      );
      resumedApplications.push(cand.id);
    }
  }

  return {
    pausedApplications,
    reconciledSheetRows,
    reconciledDriveFolders,
    reconciledSyncJobs,
    missingOriginals,
    blockedApplications: [...blockedSet],
    resumedApplications,
  };
}
