import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { StagingStorage } from '../adapters/storage.js';
import { documentUrlHeader, isProtectedHeader } from '../adapters/google.mock.js';
import type { DrivePort, SheetsPort } from '../adapters/google-port.js';
import type { Locale, RequirementStatus } from '../domain/enums.js';
import { ownerForCode } from '../domain/owners.js';
import type { OwnerSheets } from '../runtime/owner-sheets.js';
import {
  buildDriveFilename, documentLabel, driveFileUrl, driveFolderUrl,
  fieldKeyToSheetHeader, sheetHeaderToFieldKey,
} from '../domain/sheet-mapping.js';
import {
  PRODUCTION_2027_MISSING_DOCS_HEADER,
  PRODUCTION_2027_PASSPORT_HEADER,
  PRODUCTION_2027_PRESENT_DOCS_HEADER,
  isProduction2027ProtectedHeader,
  isProduction2027StaffOwned,
  production2027HeaderToFieldKey,
  projectProduction2027Row,
} from '../domain/workbook-2027.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { normalizePassportNumber } from '../security/hmac.js';
import { redactError } from '../security/redaction.js';
import { withTransaction, queryOne } from '../repositories/db.js';
import { reserveSheetRow, enqueueOutboxMessage } from '../repositories/records.js';
import { reconcileRow } from '../conversation/reconcile.js';
import { buildProgress } from '../conversation/progress.js';
import { requiredContactFieldsComplete } from '../conversation/contact-fields.js';
import { askContactFieldMessage, askVisaTypeMessage, completionMessage } from '../conversation/i18n.js';

export interface SyncContext {
  readonly ownerSheets?: OwnerSheets;
  readonly pool: Pool;
  readonly storage: StagingStorage;
  readonly storageKey: Buffer;
  readonly fieldKey: Buffer;
  readonly drive: DrivePort;
  readonly sheets: SheetsPort;
  readonly spreadsheetId: string;
  readonly sheetTabId: string;
  readonly now: string;
}

export interface SyncInput {
  readonly syncJobId: string;
  readonly applicationId: string;
  readonly documentId: string | null;
  readonly confirmationId: string;
  readonly category: string;
  readonly revision: number;
}

export interface SyncOutcome {
  readonly ok: boolean;
  readonly reason?: string;
  readonly checkpoint: string;
  readonly rowNumber?: number;
  readonly fileId?: string;
}

interface SyncRow {
  id: string;
  application_id: string;
  document_id: string | null;
  confirmation_id: string;
  state: string;
  checkpoint: string;
  attempt_count: number;
}

interface Preconditions {
  onboardingVersion: number;
  studentId: string;
  ownerId: string;
  ownerCode: string;
  ownerDriveRootId: string;
  country: string;
  degree: string;
  visaType: string;
  appStatus: string;
  locale: Locale;
  fullName: string;
  stagingKey: string | null;
  mimeType: string | null;
  partCode: string;
  replacesDocumentId: string | null;
  docRevision: number;
}

async function setCheckpoint(
  client: PoolClient,
  id: string,
  leaseToken: string,
  checkpoint: string,
): Promise<void> {
  const res = await client.query(
    `UPDATE sync_jobs SET checkpoint=$3, lease_until=now() + interval '60 seconds', updated_at=now()
     WHERE id=$1 AND lease_token=$2 AND state='RUNNING'`,
    [id, leaseToken, checkpoint],
  );
  if ((res.rowCount ?? 0) === 0) throw new Error('SYNC_LEASE_LOST');
}

async function requirePreconditions(
  client: PoolClient,
  input: SyncInput,
  fieldKey: Buffer,
  context: Pick<SyncContext, 'spreadsheetId' | 'sheetTabId' | 'ownerSheets'>,
): Promise<Preconditions | null> {
  const confirmation = await queryOne<{ status: string }>(
    client, 'SELECT status FROM confirmations WHERE id=$1', [input.confirmationId],
  );
  if (confirmation?.status !== 'CONFIRMED') return null;

  const app = await queryOne<{
    status: string; onboarding_version: number; student_id: string | null; owner_id: string | null; owner_approved_at: string | null;
    current_country: string | null; degree: string | null; visa_type: string | null; locale: Locale;
  }>(
    client,
    `SELECT status, onboarding_version, student_id, owner_id, owner_approved_at, current_country, degree, visa_type, locale
     FROM applications WHERE id=$1`,
    [input.applicationId],
  );
  if (!app || app.student_id === null || app.owner_id === null || app.owner_approved_at === null
      || !['PASSPORT_SYNCING', 'COLLECTING', 'AWAITING_FINAL_CONFIRMATION', 'COMPLETE'].includes(app.status)) {
    return null;
  }

  if ((app.onboarding_version === 2 || app.onboarding_version === 3) && (!app.current_country || !app.degree)) return null;
  if (app.onboarding_version !== 3 && input.category !== 'PASSPORT') {
    const passport = await queryOne<{ state: string }>(
      client,
      `SELECT state FROM documents WHERE application_id=$1 AND category='PASSPORT'
       AND state='SAVED' ORDER BY created_at LIMIT 1`,
      [input.applicationId],
    );
    if (!passport) return null;
  }

  const owner = await queryOne<{ code: string; drive_root_id: string }>(
    client, 'SELECT code, drive_root_id FROM owners WHERE id=$1 AND active=1', [app.owner_id],
  );
  const student = await queryOne<{ cipher_confirmed_full_name: string }>(
    client, 'SELECT cipher_confirmed_full_name FROM students WHERE id=$1', [app.student_id],
  );
  if (!owner || !student || ownerForCode(owner.code) === null || !owner.drive_root_id.trim()) return null;
  const code = ownerForCode(owner.code)!;
  const destination = context.ownerSheets ? context.ownerSheets[code] : context;
  if (!destination || !destination.spreadsheetId.trim() || !destination.sheetTabId.trim()) return null;

  // A changed destination needs explicit migration, never reuse an unrelated row/folder receipt.
  const routeConflict = await queryOne<{ conflict: boolean }>(client,
    `SELECT EXISTS (SELECT 1 FROM sheet_rows WHERE student_id=$1
       AND (spreadsheet_id<>$2 OR sheet_tab_id<>$3))
       OR EXISTS (SELECT 1 FROM drive_folders WHERE student_id=$1
       AND (owner_id<>$4 OR parent_drive_id IS DISTINCT FROM $5))
       OR EXISTS (SELECT 1 FROM owners WHERE id<>$4 AND drive_root_id=$5 AND active=1) AS conflict`,
    [app.student_id, destination.spreadsheetId, destination.sheetTabId, app.owner_id, owner.drive_root_id]);
  if (routeConflict?.conflict) return null;

  let stagingKey: string | null = null;
  let mimeType: string | null = null;
  let partCode = 'SINGLE';
  let replacesDocumentId: string | null = null;
  let docRevision = input.revision;

  if (input.documentId !== null) {
    const doc = await queryOne<{ replaces_document_id: string | null; revision: number }>(
      client,
      'SELECT replaces_document_id, revision FROM documents WHERE id=$1',
      [input.documentId],
    );
    const part = await queryOne<{ staging_key: string | null; mime_type: string | null; part_code: string }>(
      client,
      `SELECT staging_key, mime_type, part_code FROM document_parts
       WHERE document_id=$1 ORDER BY created_at LIMIT 1`,
      [input.documentId],
    );
    if (!part?.staging_key) return null;
    stagingKey = part.staging_key;
    mimeType = part.mime_type;
    partCode = part.part_code;
    replacesDocumentId = doc?.replaces_document_id ?? null;
    docRevision = doc?.revision ?? input.revision;
  }

  return {
    onboardingVersion: app.onboarding_version,
    studentId: app.student_id,
    ownerId: app.owner_id,
    ownerCode: owner.code,
    ownerDriveRootId: owner.drive_root_id,
    country: app.current_country ?? 'ITA',
    degree: app.degree ?? '',
    visaType: app.visa_type ?? '',
    appStatus: app.status,
    locale: app.locale,
    fullName: decryptField(student.cipher_confirmed_full_name, fieldKey),
    stagingKey,
    mimeType,
    partCode,
    replacesDocumentId,
    docRevision,
  };
}

async function resolveStudentFolderHierarchy(
  drive: DrivePort,
  pre: Preconditions,
): Promise<{ readonly folderId: string; readonly folderKey: string }> {
  const studentKey = pre.onboardingVersion === 2 || pre.onboardingVersion === 3
    ? `${pre.ownerCode}/${pre.country}/${pre.degree}/${pre.studentId}`
    : `${pre.ownerCode}/${pre.country}/${pre.studentId}`;
  const studentFolderId = await drive.resolveFolder(studentKey, pre.ownerDriveRootId, pre.fullName);
  return { folderId: studentFolderId, folderKey: studentKey };
}

export async function runSyncJob(ctx: SyncContext, input: SyncInput): Promise<SyncOutcome> {
  const prior = await queryOne<{ state: string }>(
    ctx.pool, 'SELECT state FROM sync_jobs WHERE id=$1', [input.syncJobId],
  );
  if (prior?.state === 'SUCCEEDED') return { ok: true, checkpoint: 'SHEET_VERIFIED' };

  const leaseToken = randomUUID();
  const claimed = await withTransaction(ctx.pool, async (client) => queryOne<SyncRow>(
    client,
    `UPDATE sync_jobs SET state='RUNNING', lease_token=$2, lease_until=now() + interval '60 seconds',
       attempt_count=attempt_count+1, updated_at=now()
     WHERE id=$1 AND (state IN ('QUEUED','RETRY') OR (state='RUNNING' AND lease_until <= now()))
     RETURNING *`,
    [input.syncJobId, leaseToken],
  ));
  if (!claimed) return { ok: false, reason: 'NOT_CLAIMABLE', checkpoint: 'NONE' };
  if (claimed.state === 'SUCCEEDED') return { ok: true, checkpoint: 'SHEET_VERIFIED' };

  const pre = await withTransaction(ctx.pool, (client) => requirePreconditions(client, input, ctx.fieldKey, ctx));
  if (!pre) {
    await ctx.pool.query(
      `UPDATE sync_jobs SET state='REVIEW', updated_at=now() WHERE id=$1`, [input.syncJobId],
    );
    return { ok: false, reason: 'PRECONDITION_FAILED', checkpoint: claimed.checkpoint };
  }

  if (ctx.ownerSheets) ctx = { ...ctx, ...ctx.ownerSheets[ownerForCode(pre.ownerCode)!] };
  let checkpoint = claimed.checkpoint;
  try {
    let fileId: string | null = null;
    let folderId: string | null = null;

    if (input.documentId !== null) {
      const partRow = await queryOne<{ drive_file_id: string | null }>(
        ctx.pool,
        `SELECT drive_file_id FROM document_parts WHERE document_id=$1 AND part_code=$2`,
        [input.documentId, pre.partCode],
      );
      fileId = partRow?.drive_file_id ?? null;
    } else if (checkpoint === 'CONFIRMED' || checkpoint === 'NONE') {
      // Field-only confirmation (e.g. contact fields) skips binary upload.
      checkpoint = 'UPLOAD_VERIFIED';
    }

    const existingFolder = await queryOne<{ drive_id: string | null; folder_key: string }>(
      ctx.pool,
      `SELECT drive_id,folder_key FROM drive_folders WHERE student_id=$1 ORDER BY updated_at DESC LIMIT 1`,
      [pre.studentId],
    );
    folderId = existingFolder?.drive_id ?? null;

    if (checkpoint === 'CONFIRMED' || checkpoint === 'NONE') {
      const resolved = existingFolder?.drive_id
        ? { folderId:existingFolder.drive_id,folderKey:existingFolder.folder_key }
        : existingFolder
          ? { folderId:await ctx.drive.resolveFolder(existingFolder.folder_key,pre.ownerDriveRootId,pre.fullName),folderKey:existingFolder.folder_key }
          : await resolveStudentFolderHierarchy(ctx.drive, pre);
      folderId = resolved.folderId;
      await withTransaction(ctx.pool, async (client) => {
        await client.query(
          `INSERT INTO drive_folders
             (id, folder_key, owner_id, country_code, student_id, parent_drive_id, drive_id, state, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'CREATED',$8)
           ON CONFLICT (folder_key) DO UPDATE SET drive_id=EXCLUDED.drive_id, state='CREATED', updated_at=EXCLUDED.updated_at`,
          [`folder:${pre.studentId}`, resolved.folderKey, pre.ownerId, pre.country, pre.studentId,
            pre.ownerDriveRootId, resolved.folderId, ctx.now],
        );
        await setCheckpoint(client, input.syncJobId, leaseToken, 'FOLDER_READY');
      });
      checkpoint = 'FOLDER_READY';
    }

    if (checkpoint === 'FOLDER_READY' && input.documentId !== null && pre.stagingKey !== null) {
      if (folderId === null) {
        const resolved = existingFolder?.drive_id
        ? { folderId:existingFolder.drive_id,folderKey:existingFolder.folder_key }
        : existingFolder
          ? { folderId:await ctx.drive.resolveFolder(existingFolder.folder_key,pre.ownerDriveRootId,pre.fullName),folderKey:existingFolder.folder_key }
          : await resolveStudentFolderHierarchy(ctx.drive, pre);
        folderId = resolved.folderId;
      }

      // Pre-generate and persist Drive file ID before upload so ambiguous responses reconcile safely.
      let reservedFileId = fileId;
      if (reservedFileId === null) {
        reservedFileId = await ctx.drive.generateId();
        await ctx.pool.query(
          `UPDATE document_parts SET drive_file_id=$2 WHERE document_id=$1 AND part_code=$3`,
          [input.documentId, reservedFileId, pre.partCode],
        );
      }

      const bytes = await ctx.storage.read(pre.stagingKey, ctx.storageKey);
      const name = buildDriveFilename({
        fullName: pre.fullName,
        category: input.category,
        mimeType: pre.mimeType,
        partCode: pre.partCode,
        version: pre.docRevision,
      });
      const uploaded = await ctx.drive.upload(
        reservedFileId, name, folderId, bytes.length, bytes, pre.mimeType ?? 'application/pdf',
      );
      const verified = await ctx.drive.get(uploaded.id);
      if (!verified || verified.size !== bytes.length) throw new Error('DRIVE_READBACK_MISMATCH');

      // Replacement workflow: archive prior active Drive file before switching references.
      if (pre.replacesDocumentId !== null) {
        const oldParts = await ctx.pool.query<{ drive_file_id: string | null }>(
          `SELECT drive_file_id FROM document_parts WHERE document_id=$1 AND drive_file_id IS NOT NULL`,
          [pre.replacesDocumentId],
        );
        for (const oldPart of oldParts.rows) {
          if (oldPart.drive_file_id) {
            await ctx.drive.archive(oldPart.drive_file_id, `archive-v${Math.max(1, pre.docRevision - 1)}`);
          }
        }
      }

      await withTransaction(ctx.pool, async (client) => {
        await client.query(
          `UPDATE document_parts SET drive_file_id=$2 WHERE document_id=$1 AND part_code=$3`,
          [input.documentId, uploaded.id, pre.partCode],
        );
        await setCheckpoint(client, input.syncJobId, leaseToken, 'UPLOAD_VERIFIED');
      });
      fileId = uploaded.id;
      checkpoint = 'UPLOAD_VERIFIED';
    }

    if (checkpoint === 'UPLOAD_VERIFIED') {
      if (folderId === null) {
        const resolved = existingFolder?.drive_id
          ? { folderId: existingFolder.drive_id, folderKey: existingFolder.folder_key }
          : existingFolder
            ? { folderId: await ctx.drive.resolveFolder(existingFolder.folder_key, pre.ownerDriveRootId, pre.fullName), folderKey: existingFolder.folder_key }
            : await resolveStudentFolderHierarchy(ctx.drive, pre);
        folderId = resolved.folderId;
        await ctx.pool.query(
          `INSERT INTO drive_folders
             (id, folder_key, owner_id, country_code, student_id, parent_drive_id, drive_id, state, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'CREATED',$8)
           ON CONFLICT (folder_key) DO UPDATE SET drive_id=EXCLUDED.drive_id, state='CREATED', updated_at=EXCLUDED.updated_at`,
          [`folder:${pre.studentId}`, resolved.folderKey, pre.ownerId, pre.country, pre.studentId,
            pre.ownerDriveRootId, resolved.folderId, ctx.now],
        );
      }
      const isProd2027 = ctx.sheets.schema === 'production-2027';
      const fieldRows = await ctx.pool.query<{ field_key: string; cipher_confirmed_value: string }>(
        `SELECT field_key, cipher_confirmed_value FROM student_fields
         WHERE application_id=$1 AND state IN ('CONFIRMED','SYNC_PENDING','SYNCED')
           AND cipher_confirmed_value IS NOT NULL`,
        [input.applicationId],
      );
      const fieldMap: Record<string, string> = {};
      for (const field of fieldRows.rows) {
        fieldMap[field.field_key] = decryptField(field.cipher_confirmed_value, ctx.fieldKey);
      }

      let adoptedRowNumber: number | undefined;
      let minNextRow: number | undefined;
      const normalizedPassport = normalizePassportNumber(fieldMap['passport_number'] ?? '');
      if (isProd2027) {
        const existingSheetRow = await queryOne<{ row_number: number }>(
          ctx.pool,
          `SELECT row_number FROM sheet_rows WHERE student_id=$1`,
          [pre.studentId],
        );
        if (existingSheetRow === null) {
          if (normalizedPassport && ctx.sheets.findRowByPassport) {
            adoptedRowNumber = (await ctx.sheets.findRowByPassport(normalizedPassport)) ?? undefined;
          }
          if (adoptedRowNumber === undefined && ctx.sheets.nextAvailableRow) {
            minNextRow = await ctx.sheets.nextAvailableRow();
          }
        }
      }

      let rowNumber = await withTransaction(ctx.pool, (client) => reserveSheetRow(client, {
        studentId: pre.studentId, spreadsheetId: ctx.spreadsheetId, tabId: ctx.sheetTabId,
        revision: input.revision, now: ctx.now,
        ...(adoptedRowNumber !== undefined ? { adoptedRowNumber } : {}),
        ...(minNextRow !== undefined ? { minNextRow } : {}),
      }));
      let existing = await ctx.sheets.readRow(rowNumber);

      if (isProd2027) {
        const sheetPassport = existing?.get(PRODUCTION_2027_PASSPORT_HEADER);
        if (sheetPassport && normalizedPassport && normalizePassportNumber(sheetPassport) !== normalizedPassport) {
          const movedRow = ctx.sheets.findRowByPassport
            ? await ctx.sheets.findRowByPassport(normalizedPassport)
            : null;
          if (movedRow !== null && movedRow !== rowNumber) {
            rowNumber = movedRow;
            existing = await ctx.sheets.readRow(rowNumber);
            await ctx.pool.query(
              `UPDATE sheet_rows SET row_number=$2, updated_at=$3 WHERE student_id=$1`,
              [pre.studentId, rowNumber, ctx.now],
            );
          } else {
            await ctx.pool.query(
              `UPDATE sync_jobs SET state='REVIEW', checkpoint='WRONG_ROW_PASSPORT', updated_at=now() WHERE id=$1`,
              [input.syncJobId],
            );
            return { ok: false, reason: 'WRONG_ROW_PASSPORT', checkpoint, rowNumber };
          }
        }
      } else if (existing && existing.get('Student UUID') && existing.get('Student UUID') !== pre.studentId) {
        const movedRow = ctx.sheets.findRowByUuid
          ? await ctx.sheets.findRowByUuid(pre.studentId)
          : null;
        if (movedRow !== null && movedRow !== rowNumber) {
          rowNumber = movedRow;
          existing = await ctx.sheets.readRow(rowNumber);
          await ctx.pool.query(
            `UPDATE sheet_rows SET row_number=$2, updated_at=$3 WHERE student_id=$1`,
            [pre.studentId, rowNumber, ctx.now],
          );
        } else {
          await ctx.pool.query(
            `UPDATE sync_jobs SET state='REVIEW', checkpoint='WRONG_ROW_UUID', updated_at=now() WHERE id=$1`,
            [input.syncJobId],
          );
          return { ok: false, reason: 'WRONG_ROW_UUID', checkpoint, rowNumber };
        }
      }

      const baseRow = await queryOne<{ cipher_last_verified_projection: string | null }>(
        ctx.pool, 'SELECT cipher_last_verified_projection FROM sheet_rows WHERE student_id=$1', [pre.studentId],
      );
      const base = baseRow?.cipher_last_verified_projection
        ? JSON.parse(decryptField(baseRow.cipher_last_verified_projection, ctx.fieldKey)) as Record<string, string>
        : {};
      const sheetValues = existing ? Object.fromEntries(existing.entries()) : {};

      // Project ALL active saved document URLs for this application plus the current confirmed document.
      const savedDocs = await ctx.pool.query<{ category: string; drive_file_id: string }>(
        `SELECT d.category, dp.drive_file_id
         FROM document_parts dp
         JOIN documents d ON d.id = dp.document_id
         WHERE d.application_id=$1 AND d.state='SAVED'
           AND d.category IS NOT NULL AND dp.drive_file_id IS NOT NULL
           AND ($2::text IS NULL OR d.id <> $2)
           AND ($3::text IS NULL OR d.id <> $3)
         ORDER BY d.created_at, dp.part_code`,
        [input.applicationId, input.documentId, pre.replacesDocumentId],
      );
      const urlsByCategory = new Map<string, string[]>();
      for (const row of savedDocs.rows) {
        const list = urlsByCategory.get(row.category) ?? [];
        list.push(driveFileUrl(row.drive_file_id));
        urlsByCategory.set(row.category, list);
      }
      if (input.documentId !== null) {
        if (fileId === null) throw new Error('DRIVE_ID_MISSING');
        const list = urlsByCategory.get(input.category) ?? [];
        list.push(driveFileUrl(fileId));
        urlsByCategory.set(input.category, list);
      }

      let database: Record<string, string>;
      if (isProd2027) {
        const reqRows = await ctx.pool.query<{ category: string; mandatory: number; status: string }>(
          `SELECT category, mandatory, status FROM requirements WHERE application_id=$1 AND active=1`,
          [input.applicationId],
        );
        const savedCats = new Set(urlsByCategory.keys());
        const missingMandatoryCategories = reqRows.rows
          .filter((r) => r.mandatory === 1 && !['SAVED', 'EXEMPT'].includes(r.status) && !savedCats.has(r.category))
          .map((r) => r.category);

        const existingPresent = existing?.get(PRODUCTION_2027_PRESENT_DOCS_HEADER);
        database = projectProduction2027Row({
          fullName: pre.fullName,
          degree: pre.degree,
          folderUrl: folderId !== null ? driveFolderUrl(folderId) : null,
          fields: fieldMap,
          savedCategories: [...savedCats],
          missingMandatoryCategories,
          ...(existingPresent !== undefined ? { existingPresentDocuments: existingPresent } : {}),
        });

        for (const h of Object.keys(sheetValues)) {
          if (isProduction2027StaffOwned(h)) delete sheetValues[h];
        }
        // Legacy adoption non-clobber guard: preserve existing non-empty legacy cells on first sync.
        if (Object.keys(base).length === 0 && existing !== null) {
          for (const [h, val] of Object.entries(sheetValues)) {
            if (h !== PRODUCTION_2027_PRESENT_DOCS_HEADER && h !== PRODUCTION_2027_MISSING_DOCS_HEADER) {
              base[h] = val;
              if (h !== PRODUCTION_2027_PASSPORT_HEADER) {
                database[h] = val;
              }
            } else {
              base[h] = val;
            }
          }
        }
      } else {
        database = {
          'Student UUID': pre.studentId,
          'Profile Revision': String(input.revision),
          Owner: pre.ownerCode,
          'Current Country': pre.country,
          ...(pre.degree ? { 'Degree Type': pre.degree } : {}),
          ...(pre.visaType ? { 'Visa Type': pre.visaType } : {}),
          'Full Name': pre.fullName,
          ...(folderId !== null ? { 'Drive Folder URL': driveFolderUrl(folderId) } : {}),
          'Last Sync UTC': ctx.now,
        };
        for (const [key, value] of Object.entries(fieldMap)) {
          const header = fieldKeyToSheetHeader(key);
          if (header !== null && (ctx.sheets.headers as readonly string[]).includes(header)) {
            database[header] = value;
          }
        }
        for (const [cat, urls] of urlsByCategory.entries()) {
          const urlHeader = documentUrlHeader(cat);
          if ((ctx.sheets.headers as readonly string[]).includes(urlHeader)) {
            database[urlHeader] = [...new Set(urls)].join('\n');
          }
        }
      }

      const result = reconcileRow(
        base,
        sheetValues,
        database,
        isProd2027 ? isProduction2027ProtectedHeader : isProtectedHeader,
      );
      if (result.conflicts.length > 0) {
        await withTransaction(ctx.pool, async (client) => {
          for (const header of result.conflicts) {
            await client.query(
              `INSERT INTO sheet_edit_conflicts
                 (id, student_id, field_key, base_revision, cipher_base_value,
                  cipher_sheet_value, cipher_db_value, state, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8)
               ON CONFLICT (student_id, field_key) WHERE state='OPEN' DO NOTHING`,
              [
                `conflict:${randomUUID()}`,
                pre.studentId,
                header,
                input.revision,
                base[header] !== undefined ? encryptField(base[header], ctx.fieldKey, 1) : null,
                sheetValues[header] !== undefined ? encryptField(sheetValues[header], ctx.fieldKey, 1) : null,
                database[header] !== undefined ? encryptField(database[header], ctx.fieldKey, 1) : null,
                ctx.now,
              ],
            );
          }
          await client.query(
            `UPDATE sync_jobs SET state='REVIEW', checkpoint='SHEET_CONFLICT', updated_at=now() WHERE id=$1`,
            [input.syncJobId],
          );
        });
        return { ok: false, reason: 'SHEET_CONFLICT', checkpoint: 'SHEET_CONFLICT', rowNumber };
      }

      await ctx.sheets.updateCells(rowNumber, result.writes);
      const writeEntries = Object.entries(result.writes);
      if (writeEntries.length > 0) {
        // Single row readback avoids N+1 Google Sheets API GET calls and 429 quota exhaustion.
        const verifiedRow = await ctx.sheets.readRow(rowNumber);
        for (const [key, value] of writeEntries) {
          const readBack = verifiedRow?.get(key) ?? null;
          if (readBack !== value) throw new Error('SHEET_READBACK_MISMATCH');
        }
      }

      await withTransaction(ctx.pool, async (client) => {
        for (const [header, value] of Object.entries(result.imports)) {
          const canonicalKey = isProd2027 ? production2027HeaderToFieldKey(header) : sheetHeaderToFieldKey(header);
          await client.query(
            `INSERT INTO student_fields
               (application_id, field_key, cipher_confirmed_value, state, source_kind, revision, updated_at)
             VALUES ($1,$2,$3,'SYNCED','SHEETS_MANUAL',1,$4)
             ON CONFLICT (application_id, field_key) DO UPDATE SET
               cipher_confirmed_value=EXCLUDED.cipher_confirmed_value,
               state='SYNCED', source_kind='SHEETS_MANUAL',
               revision=student_fields.revision+1, updated_at=EXCLUDED.updated_at`,
            [input.applicationId, canonicalKey, encryptField(value, ctx.fieldKey, 1), ctx.now],
          );
          await client.query(
            `INSERT INTO audit_events (id,application_id,actor_kind,action,object_id,result_code,event_at)
             VALUES ($1,$2,'SHEETS_MANUAL','CELL_IMPORTED',$3,'IMPORTED',$4)`,
            [`audit:${randomUUID()}`, input.applicationId, canonicalKey, ctx.now],
          );
        }

        const projection = { ...base, ...result.writes, ...result.imports };
        await client.query(
          `UPDATE sheet_rows SET cipher_last_verified_projection=$2, last_verified_revision=$3,
             state='WRITTEN', last_reconciled_at=$4, updated_at=$4
           WHERE student_id=$1`,
          [pre.studentId, encryptField(JSON.stringify(projection), ctx.fieldKey, 1), input.revision, ctx.now],
        );

        await client.query(
          `UPDATE student_fields SET state='SYNCED', updated_at=$2
           WHERE application_id=$1 AND state IN ('CONFIRMED','SYNC_PENDING')`,
          [input.applicationId, ctx.now],
        );

        if (input.documentId !== null) {
          if (pre.replacesDocumentId !== null) {
            await client.query(
              `UPDATE documents SET state='SUPERSEDED', updated_at=$2 WHERE id=$1`,
              [pre.replacesDocumentId, ctx.now],
            );
          }
          await client.query(
            `UPDATE documents SET state='SAVED', saved_at=$2, updated_at=$2 WHERE id=$1`,
            [input.documentId, ctx.now],
          );

          // Evaluate multipart requirement completeness (e.g. FATHER_NID requires FRONT + BACK).
          const req = await queryOne<{ id: string; required_parts_json: string[] }>(
            client,
            `SELECT id, required_parts_json FROM requirements
             WHERE application_id=$1 AND category=$2 AND active=1`,
            [input.applicationId, input.category],
          );
          if (req !== null) {
            const requiredParts = Array.isArray(req.required_parts_json) ? req.required_parts_json : [];
            let nextReqStatus: RequirementStatus = 'SAVED';
            if (requiredParts.length > 0) {
              const savedParts = await client.query<{ part_code: string }>(
                `SELECT DISTINCT dp.part_code
                 FROM document_parts dp
                 JOIN documents d ON d.id = dp.document_id
                 WHERE d.application_id=$1 AND d.category=$2 AND d.state='SAVED'`,
                [input.applicationId, input.category],
              );
              const have = new Set(savedParts.rows.map((p) => p.part_code.toUpperCase()));
              const allPresent = requiredParts.every((part) => !part.startsWith('STAFF_') && have.has(part.toUpperCase()));
              nextReqStatus = allPresent ? 'SAVED' : 'PARTIAL';
            }
            await client.query(
              `UPDATE requirements SET status=$2 WHERE id=$1`,
              [req.id, nextReqStatus],
            );
          }
        }

        const finalized = await client.query(
          `UPDATE sync_jobs SET state='SUCCEEDED', checkpoint='SHEET_VERIFIED',
             lease_token=NULL, lease_until=NULL, updated_at=now()
           WHERE id=$1 AND lease_token=$2 AND state='RUNNING'`,
          [input.syncJobId, leaseToken],
        );
        if ((finalized.rowCount ?? 0) === 0) throw new Error('SYNC_LEASE_LOST');

        const authorizedContact = await queryOne<{ contact_id: string }>(
          client,
          `SELECT contact_id FROM contact_applications
           WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
          [input.applicationId],
        );

        if (input.category === 'PASSPORT' && pre.appStatus === 'PASSPORT_SYNCING') {
          if (pre.onboardingVersion === 2) await client.query(`UPDATE applications SET onboarding_step=$2,visa_type=CASE WHEN current_country='ITA' THEN visa_type ELSE 'OUTSIDE_ITALY' END WHERE id=$1`, [input.applicationId, pre.country === 'ITA' ? 'VISA_V2' : 'CONTACT_EMAIL']);
          await client.query(
            `UPDATE applications SET status='COLLECTING', revision=revision+1, updated_at=$2
             WHERE id=$1 AND status='PASSPORT_SYNCING'`,
            [input.applicationId, ctx.now],
          );
          if (authorizedContact !== null) {
            await enqueueOutboxMessage(client, {
              id: `outbox:contact:${input.applicationId}`,
              idempotencyKey: `contact:${input.applicationId}:mobile_number`,
              contactId: authorizedContact.contact_id,
              applicationId: input.applicationId,
              messageKind: 'CONTACT_QUESTION',
              payload: pre.onboardingVersion === 2 ? (pre.country === 'ITA' ? askVisaTypeMessage(true, pre.locale) : askContactFieldMessage(pre.locale, 'email')) : askContactFieldMessage(pre.locale, 'mobile_number'),
              fieldKey: ctx.fieldKey,
              keyVersion: 1,
              now: ctx.now,
            });
          }
        } else if (authorizedContact !== null && pre.onboardingVersion !== 3) {
          await enqueueOutboxMessage(client, {
            id: `outbox:sync:${input.syncJobId}`,
            idempotencyKey: `syncack:${input.syncJobId}`,
            contactId: authorizedContact.contact_id,
            applicationId: input.applicationId,
            messageKind: 'SYNC_ACK',
            payload: input.documentId !== null ? `${documentLabel(input.category)} saved` : 'Contact details saved',
            fieldKey: ctx.fieldKey,
            keyVersion: 1,
            now: ctx.now,
          });
        }

        // Check overall completion: all mandatory categories SAVED + contact fields complete + 0 conflicts.
        const reqRows = await client.query<{ category: string; mandatory: number; status: RequirementStatus }>(
          `SELECT category, mandatory, status FROM requirements WHERE application_id=$1 AND active=1`,
          [input.applicationId],
        );
        const openConflicts = await queryOne<{ count: string }>(
          client,
          `SELECT count(*)::text AS count FROM student_fields WHERE application_id=$1 AND state='CONFLICT'`,
          [input.applicationId],
        );
        const progress = buildProgress(
          reqRows.rows.map((r) => ({ category: r.category, mandatory: r.mandatory === 1, status: r.status })),
          Number(openConflicts?.count ?? 0),
        );
        if (pre.onboardingVersion !== 3 && progress.complete && pre.appStatus === 'COLLECTING') {
          const contactsOk = await requiredContactFieldsComplete(client, input.applicationId);
          if (contactsOk && authorizedContact !== null) {
            const checklistRev = await queryOne<{ checklist_revision: number }>(
              client, 'SELECT checklist_revision FROM applications WHERE id=$1', [input.applicationId],
            );
            await client.query(
              `UPDATE applications SET status='COMPLETE', revision=revision+1, updated_at=$2
               WHERE id=$1 AND status='COLLECTING'`,
              [input.applicationId, ctx.now],
            );
            await enqueueOutboxMessage(client, {
              id: `outbox:complete:${input.applicationId}:r${checklistRev?.checklist_revision ?? 0}`,
              idempotencyKey: `complete:${input.applicationId}:r${checklistRev?.checklist_revision ?? 0}`,
              contactId: authorizedContact.contact_id,
              applicationId: input.applicationId,
              messageKind: 'COMPLETION',
              payload: completionMessage(pre.locale),
              fieldKey: ctx.fieldKey,
              keyVersion: 1,
              now: ctx.now,
            });
          }
        }
      });
      checkpoint = 'SHEET_VERIFIED';
    }

    return { ok: true, checkpoint, ...(fileId !== null ? { fileId } : {}) };
  } catch (error) {
    const safeError = redactError(error).slice(0, 100);
    await ctx.pool.query(
      `UPDATE sync_jobs SET state='RETRY', checkpoint=$2, lease_token=NULL, lease_until=NULL,
         next_attempt_at=now() + interval '5 seconds', last_error_code=$3, updated_at=now()
       WHERE id=$1 AND lease_token=$4 AND state='RUNNING'`,
      [input.syncJobId, checkpoint, safeError, leaseToken],
    );
    return { ok: false, reason: safeError, checkpoint };
  }
}

export async function archiveReplacement(
  ctx: SyncContext,
  input: { readonly oldFileId: string; readonly archiveKey: string },
): Promise<void> {
  await ctx.drive.archive(input.oldFileId, input.archiveKey);
}

// Adopts a pre-existing verified Sheet row for a student without creating duplicates.
export async function adoptExistingSheetRow(
  ctx: Pick<SyncContext, 'pool' | 'sheets' | 'fieldKey' | 'spreadsheetId' | 'sheetTabId' | 'now'>,
  input: { readonly studentId: string; readonly rowNumber: number },
): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const row = await ctx.sheets.readRow(input.rowNumber);
  if (row === null) return { ok: false, reason: 'ROW_EMPTY' };
  const existingUuid = row.get('Student UUID');
  if (existingUuid && existingUuid !== input.studentId) {
    return { ok: false, reason: 'UUID_MISMATCH' };
  }
  const projection = Object.fromEntries(row.entries());
  projection['Student UUID'] = input.studentId;
  await ctx.sheets.updateCells(input.rowNumber, { 'Student UUID': input.studentId });
  await withTransaction(ctx.pool, async (client) => {
    await client.query(
      `INSERT INTO sheet_rows
         (student_id, spreadsheet_id, sheet_tab_id, row_number, last_verified_revision,
          cipher_last_verified_projection, last_reconciled_at, state, updated_at)
       VALUES ($1,$2,$3,$4,1,$5,$6,'WRITTEN',$6)
       ON CONFLICT (student_id) DO UPDATE SET
         row_number=EXCLUDED.row_number,
         cipher_last_verified_projection=EXCLUDED.cipher_last_verified_projection,
         last_reconciled_at=EXCLUDED.last_reconciled_at,
         state='WRITTEN', updated_at=EXCLUDED.updated_at`,
      [input.studentId, ctx.spreadsheetId, ctx.sheetTabId, input.rowNumber,
        encryptField(JSON.stringify(projection), ctx.fieldKey, 1), ctx.now],
    );
    await client.query(
      `INSERT INTO sheet_counters (spreadsheet_id, sheet_tab_id, next_row)
       VALUES ($1,$2,$3)
       ON CONFLICT (spreadsheet_id, sheet_tab_id) DO UPDATE SET
         next_row = GREATEST(sheet_counters.next_row, EXCLUDED.next_row)`,
      [ctx.spreadsheetId, ctx.sheetTabId, input.rowNumber + 1],
    );
  });
  return { ok: true };
}
