import type { Pool, PoolClient } from 'pg';
import { queryOne, withTransaction } from './db.js';
import type { RequirementRule } from '../domain/checklist.js';
import type { Locale } from '../domain/enums.js';
import { hmacHex, hmacToken, normalizePassportNumber } from '../security/hmac.js';
import { encryptField } from '../security/encryption.js';

export interface ContactInput {
  readonly id: string;
  readonly waAddress: string;
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly now: string;
}

export async function insertContact(client: PoolClient, input: ContactInput): Promise<void> {
  await client.query(
    `INSERT INTO contacts (id, wa_lookup_hmac, cipher_wa_address, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$4)`,
    [input.id, hmacHex(input.waHmacKey, input.waAddress),
      encryptField(input.waAddress, input.fieldKey, input.keyVersion), input.now],
  );
}

export async function insertApplication(
  client: PoolClient,
  input: { readonly id: string; readonly contactId: string; readonly now: string },
): Promise<void> {
  await client.query(
    `INSERT INTO applications (id, status, locale, last_activity_at, created_at, updated_at)
     VALUES ($1,'ONBOARDING','en',$2,$2,$2)`,
    [input.id, input.now],
  );
  await client.query(
    `INSERT INTO contact_applications
       (contact_id, application_id, authorization_state, relationship, authorized_at)
     VALUES ($1,$2,'AUTHORIZED','SELF',$3)`,
    [input.contactId, input.id, input.now],
  );
  await client.query(
    `INSERT INTO conversations (contact_id, selected_application_id, revision, updated_at)
     VALUES ($1,$2,0,$3)`,
    [input.contactId, input.id, input.now],
  );
}

export async function insertRequirements(
  client: PoolClient,
  applicationId: string,
  rules: readonly RequirementRule[],
): Promise<void> {
  for (const rule of rules) {
    await client.query(
      `INSERT INTO requirements
         (id, application_id, category, mandatory, checklist_revision, required_parts_json, status, active)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'MISSING',1)`,
      [`req:${applicationId}:${rule.category}:${rule.checklistRevision}`, applicationId, rule.category,
        rule.mandatory ? 1 : 0, rule.checklistRevision, JSON.stringify(rule.requiredParts)],
    );
  }
}

export interface InboundDocumentInput {
  readonly messageId: string;
  readonly contactId: string;
  readonly applicationId: string;
  readonly documentId: string;
  readonly documentPartId: string;
  readonly category: string | null;
  readonly stagingKey: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly mimeType: string;
  readonly now: string;
}

export async function insertInboundDocument(
  client: PoolClient,
  input: InboundDocumentInput,
): Promise<boolean> {
  const inserted = await client.query(
    `INSERT INTO inbound_messages
       (id, contact_id, application_id, kind, received_at, processing_state, expires_at)
     VALUES ($1,$2,$3,'IMAGE',$4::timestamptz,'STAGED',$4::timestamptz + interval '7 days')
     ON CONFLICT (id) DO NOTHING`,
    [input.messageId, input.contactId, input.applicationId, input.now],
  );
  if ((inserted.rowCount ?? 0) === 0) return false;

  await client.query(
    `INSERT INTO documents (id, application_id, source_message_id, category, state, created_at, updated_at)
     VALUES ($1,$2,$3,$4,'STAGED',$5,$5)`,
    [input.documentId, input.applicationId, input.messageId, input.category, input.now],
  );
  await client.query(
    `INSERT INTO document_parts
       (id, document_id, part_code, staging_key, mime_type, byte_size, sha256, scan_status, created_at)
     VALUES ($1,$2,'SINGLE',$3,$4,$5,$6,'PASSED',$7)`,
    [input.documentPartId, input.documentId, input.stagingKey, input.mimeType,
      input.byteSize, input.sha256, input.now],
  );
  return true;
}

export async function createExtraction(
  client: PoolClient,
  input: {
    readonly id: string; readonly documentId: string; readonly revision: number;
    readonly schemaVersion: string; readonly modelId: string; readonly now: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO extractions
       (id, document_id, revision, schema_version, model_id, status, created_at)
     VALUES ($1,$2,$3,$4,$5,'VALIDATED',$6)`,
    [input.id, input.documentId, input.revision, input.schemaVersion, input.modelId, input.now],
  );
  await client.query(
    `UPDATE documents SET state='AWAITING_CONFIRMATION', updated_at=$2 WHERE id=$1`,
    [input.documentId, input.now],
  );
}

export async function createConfirmation(
  client: PoolClient,
  input: {
    readonly id: string; readonly applicationId: string; readonly documentId: string;
    readonly extractionId: string; readonly revision: number; readonly contactId: string;
    readonly tokenKey: Buffer; readonly now: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE confirmations SET status='CANCELLED', resolved_at=$2
     WHERE contact_id=$1 AND status='OPEN'`,
    [input.contactId, input.now],
  );
  await client.query(
    `INSERT INTO confirmations
       (id, application_id, document_id, extraction_id, document_revision, contact_id,
        token_hmac, status, expires_at, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9)`,
    [input.id, input.applicationId, input.documentId, input.extractionId, input.revision,
      input.contactId, hmacToken(input.tokenKey, `${input.id}:${input.documentId}:${input.revision}`),
      input.now, input.now],
  );
}

export interface ConfirmationResolution {
  readonly confirmationId: string;
  readonly tokenKey: Buffer;
  readonly contactId: string;
  readonly documentId: string;
  readonly revision: number;
  readonly snapshot: string;
  readonly now: string;
}

// Revision-, sender- and document-bound; a stale or duplicate confirmation is a no-op.
export async function resolveConfirmation(client: PoolClient, input: ConfirmationResolution): Promise<boolean> {
  const expected = hmacToken(input.tokenKey, `${input.confirmationId}:${input.documentId}:${input.revision}`);
  const result = await client.query(
    `UPDATE confirmations SET status='CONFIRMED', cipher_approved_snapshot=$5,
       resolved_at=$6
     WHERE id=$1 AND token_hmac=$2 AND contact_id=$3 AND document_id=$4
       AND status='OPEN'`,
    [input.confirmationId, expected, input.contactId, input.documentId, input.snapshot, input.now],
  );
  return (result.rowCount ?? 0) > 0;
}

export interface GateInput {
  readonly applicationId: string;
  readonly expectedRevision: number;
  readonly contactId: string;
  readonly documentId: string;
  readonly extractionId: string;
  readonly passportRevision: number;
  readonly passportNumber: string;
  readonly issuingCountry: string;
  readonly fullName: string;
  readonly nationality: string;
  readonly locale: Locale;
  readonly passportHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly adminContactId: string;
  readonly tokenKey: Buffer;
  readonly now: string;
  readonly expiresAt: string;
}

export interface GateResult {
  readonly ok: boolean;
  readonly studentId?: string;
  readonly requestId?: string;
}

export async function confirmPassportAndGate(client: PoolClient, input: GateInput): Promise<GateResult> {
  const app = await queryOne<{ status: string; revision: number }>(
    client, 'SELECT status, revision FROM applications WHERE id=$1 FOR UPDATE', [input.applicationId],
  );
  if (!app || app.status !== 'AWAITING_PASSPORT' || app.revision !== input.expectedRevision) {
    return { ok: false };
  }

  const studentId = `student:${input.applicationId}`;
  const identityId = `passport:${input.applicationId}`;
  const requestId = `ownerreq:${input.applicationId}:${input.passportRevision}`;
  const outboxId = `outbox:admin:${input.applicationId}`;

  await client.query(
    `INSERT INTO students (id, cipher_confirmed_full_name, created_at, updated_at)
     VALUES ($1,$2,$3,$3)`,
    [studentId, encryptField(input.fullName, input.fieldKey, input.keyVersion), input.now],
  );
  await client.query(
    `INSERT INTO passport_identities
       (id, student_id, passport_lookup_hmac, cipher_passport_number, issuing_country, key_version, status, confirmed_at)
     VALUES ($1,$2,$3,$4,$5,$6,'CURRENT',$7)`,
    [identityId, studentId, hmacHex(input.passportHmacKey, normalizePassportNumber(input.passportNumber)),
      encryptField(input.passportNumber, input.fieldKey, input.keyVersion), input.issuingCountry,
      input.keyVersion, input.now],
  );
  await client.query(
    `UPDATE applications SET student_id=$2, status='AWAITING_OWNER_APPROVAL',
       confirmed_nationality=$3, locale=$4, revision=revision+1, updated_at=$5
     WHERE id=$1 AND revision=$6`,
    [input.applicationId, studentId, input.nationality, input.locale, input.now, input.expectedRevision],
  );
  await client.query(
    `UPDATE confirmations SET status='CANCELLED', resolved_at=$2
     WHERE application_id=$1 AND status='OPEN'`,
    [input.applicationId, input.now],
  );
  await client.query(
    `UPDATE documents SET state='CONFIRMED', confirmed_at=$2, updated_at=$2 WHERE id=$1`,
    [input.documentId, input.now],
  );
  await client.query(
    `INSERT INTO owner_assignment_requests
       (id, application_id, passport_document_id, passport_revision, token_hmac, state, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,'PENDING',$6,$7)`,
    [requestId, input.applicationId, input.documentId, input.passportRevision,
      hmacToken(input.tokenKey, `${requestId}:${input.passportRevision}`), input.now, input.expiresAt],
  );
  await client.query(
    `INSERT INTO outbox
       (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
        cipher_minimal_payload, state, created_at, updated_at)
     VALUES ($1,$2,$3,$4,'OWNER_ASSIGNMENT','ADMIN',$5,'QUEUED',$6,$6)`,
    [outboxId, `admin:${requestId}`, input.adminContactId, input.applicationId,
      encryptField(`Case ${input.applicationId} · ${input.nationality} · ••••${input.passportNumber.slice(-4)}`,
        input.fieldKey, input.keyVersion), input.now],
  );
  await client.query(
    `INSERT INTO audit_events (id, application_id, actor_kind, action, result_code, event_at)
     VALUES ($1,$2,'STUDENT','PASSPORT_CONFIRMED','GATE_OPENED',$3)`,
    [`audit:${input.applicationId}:gate`, input.applicationId, input.now],
  );

  return { ok: true, studentId, requestId };
}

export interface ApprovalInput {
  readonly requestId: string;
  readonly token: string;
  readonly adminContactId: string;
  readonly ownerId: string;
  readonly expectedRevision: number;
  readonly now: string;
}

export async function approveAssignment(client: PoolClient, input: ApprovalInput): Promise<boolean> {
  const request = await queryOne<{ application_id: string; state: string }>(
    client, 'SELECT application_id, state FROM owner_assignment_requests WHERE id=$1 FOR UPDATE', [input.requestId],
  );
  if (!request || request.state !== 'PENDING') return false;

  const result = await client.query(
    `UPDATE owner_assignment_requests
       SET state='APPROVED', approved_owner_id=$2, approved_by=$3, decided_at=$4
     WHERE id=$1 AND token_hmac=$5 AND state='PENDING'`,
    [input.requestId, input.ownerId, input.adminContactId, input.now, input.token],
  );
  if ((result.rowCount ?? 0) === 0) return false;

  await client.query(
    `UPDATE applications SET owner_id=$2, owner_approved_at=$3,
       status='PASSPORT_SYNCING', revision=revision+1, updated_at=$3
     WHERE id=$1 AND revision=$4`,
    [request.application_id, input.ownerId, input.now, input.expectedRevision],
  );
  await client.query(
    `UPDATE outbox SET state='CANCELLED', updated_at=$2
     WHERE application_id=$1 AND recipient_role='STUDENT' AND state IN ('QUEUED','RETRY')`,
    [request.application_id, input.now],
  );
  await client.query(
    `INSERT INTO audit_events (id, application_id, actor_kind, actor_id, action, result_code, event_at)
     VALUES ($1,$2,'ADMIN',$3,'OWNER_APPROVED',$4,$5)`,
    [`audit:${input.requestId}:approve`, request.application_id, input.adminContactId, 'APPROVED', input.now],
  );
  return true;
}

export async function markPassportSynced(
  client: PoolClient,
  input: {
    readonly applicationId: string; readonly contactId: string; readonly locale: Locale;
    readonly fieldKey: Buffer; readonly now: string;
  },
): Promise<boolean> {
  const result = await client.query(
    `UPDATE applications SET status='COLLECTING', revision=revision+1, updated_at=$2
     WHERE id=$1 AND status='PASSPORT_SYNCING'`,
    [input.applicationId, input.now],
  );
  if ((result.rowCount ?? 0) === 0) return false;
  await client.query(
    `INSERT INTO outbox
       (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
        cipher_minimal_payload, state, created_at, updated_at)
     VALUES ($1,$2,$3,$4,'CONTACT_QUESTION','STUDENT',$5,'QUEUED',$6,$6)`,
    [`outbox:contact:${input.applicationId}`, `contact:${input.applicationId}`,
      input.contactId, input.applicationId,
      encryptField(input.locale === 'bn' ? 'মোবাইল নম্বর?' : 'Mobile number?', input.fieldKey, 1), input.now],
  );
  return true;
}

export async function getApplication(
  pool: Pool | PoolClient,
  id: string,
): Promise<{
  id: string; status: string; revision: number; locale: Locale; owner_id: string | null;
  student_id: string | null; confirmed_nationality: string | null; batch_generation: number;
} | null> {
  return queryOne(pool,
    `SELECT id, status, revision, locale, owner_id, student_id, confirmed_nationality, batch_generation
     FROM applications WHERE id=$1`, [id]);
}

export async function progressFor(pool: Pool | PoolClient, applicationId: string): Promise<{
  mandatory_total: string; mandatory_saved: string; mandatory_missing: string;
  optional_total: string; optional_saved: string; pending: string;
}> {
  const row = await queryOne<{
    mandatory_total: string; mandatory_saved: string; mandatory_missing: string;
    optional_total: string; optional_saved: string; pending: string;
  }>(pool,
    `SELECT
       count(*) FILTER (WHERE mandatory=1)::text AS mandatory_total,
       count(*) FILTER (WHERE mandatory=1 AND status='SAVED')::text AS mandatory_saved,
       count(*) FILTER (WHERE mandatory=1 AND status<>'SAVED')::text AS mandatory_missing,
       count(*) FILTER (WHERE mandatory=0)::text AS optional_total,
       count(*) FILTER (WHERE mandatory=0 AND status='SAVED')::text AS optional_saved,
       count(*) FILTER (WHERE status='PENDING')::text AS pending
     FROM requirements WHERE application_id=$1 AND active=1`, [applicationId]);
  if (!row) throw new Error('PROGRESS_UNAVAILABLE');
  return row;
}

export async function reserveSheetRow(
  client: PoolClient,
  input: {
    readonly studentId: string;
    readonly spreadsheetId: string;
    readonly tabId: string;
    readonly revision: number;
    readonly now: string;
    readonly adoptedRowNumber?: number;
    readonly minNextRow?: number;
  },
): Promise<number> {
  const existing = await queryOne<{ row_number: number }>(
    client,
    `SELECT row_number FROM sheet_rows WHERE student_id=$1 FOR UPDATE`,
    [input.studentId],
  );
  if (existing !== null) return existing.row_number;

  if (input.adoptedRowNumber !== undefined && input.adoptedRowNumber >= 2) {
    await client.query(
      `INSERT INTO sheet_counters (spreadsheet_id, sheet_tab_id, next_row)
       VALUES ($1,$2,$3)
       ON CONFLICT (spreadsheet_id, sheet_tab_id) DO UPDATE
         SET next_row = GREATEST(sheet_counters.next_row, EXCLUDED.next_row)`,
      [input.spreadsheetId, input.tabId, input.adoptedRowNumber + 1],
    );
    await client.query(
      `INSERT INTO sheet_rows
         (student_id, spreadsheet_id, sheet_tab_id, row_number, last_verified_revision, state, updated_at)
       VALUES ($1,$2,$3,$4,$5,'RESERVED',$6)`,
      [input.studentId, input.spreadsheetId, input.tabId, input.adoptedRowNumber, input.revision, input.now],
    );
    return input.adoptedRowNumber;
  }

  const initialNextRow = Math.max(2, input.minNextRow ?? 2);
  await client.query(
    `INSERT INTO sheet_counters (spreadsheet_id, sheet_tab_id, next_row)
     VALUES ($1,$2,$3)
     ON CONFLICT (spreadsheet_id, sheet_tab_id) DO UPDATE
       SET next_row = GREATEST(sheet_counters.next_row, EXCLUDED.next_row)`,
    [input.spreadsheetId, input.tabId, initialNextRow],
  );
  const allocated = await queryOne<{ row_number: number }>(
    client,
    `UPDATE sheet_counters SET next_row=next_row+1
     WHERE spreadsheet_id=$1 AND sheet_tab_id=$2
     RETURNING next_row - 1 AS row_number`,
    [input.spreadsheetId, input.tabId],
  );
  const rowNumber = allocated?.row_number;
  if (rowNumber === undefined || rowNumber < 2) throw new Error('SHEET_ROW_ALLOCATION_FAILED');
  await client.query(
    `INSERT INTO sheet_rows
       (student_id, spreadsheet_id, sheet_tab_id, row_number, last_verified_revision, state, updated_at)
     VALUES ($1,$2,$3,$4,$5,'RESERVED',$6)`,
    [input.studentId, input.spreadsheetId, input.tabId, rowNumber, input.revision, input.now],
  );
  return rowNumber;
}

export async function ensureDefaultOwners(
  pool: Pool | PoolClient,
  roots: { readonly mukter: string; readonly own: string },
): Promise<void> {
  await pool.query(
    `INSERT INTO owners (id, code, display_name, drive_root_id, active)
     VALUES ('owner:mukter', 'Mukter', 'Mukter', $1, 1),
            ('owner:own', 'Own', 'Own', $2, 1)
     ON CONFLICT (id) DO UPDATE SET
       drive_root_id = CASE WHEN EXCLUDED.drive_root_id <> '' THEN EXCLUDED.drive_root_id ELSE owners.drive_root_id END`,
    [roots.mukter, roots.own],
  );
}

export async function enqueueOutboxMessage(
  client: PoolClient,
  input: {
    readonly id: string;
    readonly idempotencyKey: string;
    readonly contactId: string;
    readonly applicationId: string | null;
    readonly messageKind: string;
    readonly recipientRole?: 'STUDENT' | 'ADMIN';
    readonly expectedBatchGeneration?: number | null;
    readonly payload: string;
    readonly buttons?: readonly { readonly id: string; readonly title: string }[];
    readonly template?: { readonly name: string; readonly languageCode: string; readonly parameters?: readonly string[] };
    readonly fieldKey: Buffer;
    readonly keyVersion: number;
    readonly now: string;
  },
): Promise<boolean> {
  const cipherMeta = input.buttons || input.template
    ? encryptField(
      JSON.stringify({
        ...(input.buttons ? { buttons: input.buttons } : {}),
        ...(input.template ? { template: input.template } : {}),
      }),
      input.fieldKey,
      input.keyVersion,
    )
    : null;
  const result = await client.query(
    `INSERT INTO outbox
       (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
        expected_batch_generation, cipher_minimal_payload, cipher_meta, state, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'QUEUED',$10,$10)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [input.id, input.idempotencyKey, input.contactId, input.applicationId, input.messageKind,
      input.recipientRole ?? 'STUDENT', input.expectedBatchGeneration ?? null,
      encryptField(input.payload, input.fieldKey, input.keyVersion), cipherMeta, input.now],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function withTx<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return withTransaction(pool, work);
}
