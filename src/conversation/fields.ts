import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Degree, VisaType } from '../domain/enums.js';
import { buildChecklist } from '../domain/checklist.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { hmacHex, normalizePassportNumber } from '../security/hmac.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import { insertRequirements } from '../repositories/records.js';

export interface MergeFieldsInput {
  readonly applicationId: string;
  readonly documentId: string | null;
  readonly confirmationId: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly now: string;
}

export interface MergeFieldsResult {
  readonly saved: string[];
  readonly conflicts: string[];
  readonly skippedNull: string[];
}

const SIGNIFICANT_CONFLICT_KEYS = new Set([
  'full_name', 'date_of_birth', 'ssc_gpa', 'hsc_gpa', 'bachelor_gpa', 'gpa', 'passport_number',
]);

function normalizeCompare(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

// Merges student-confirmed values into student_fields with source precedence.
// Null/missing values never overwrite confirmed values; significant name/GPA
// discrepancies enter CONFLICT + audit for staff review + student confirmation.
export async function mergeConfirmedFields(
  client: PoolClient,
  input: MergeFieldsInput,
): Promise<MergeFieldsResult> {
  const saved: string[] = [];
  const conflicts: string[] = [];
  const skippedNull: string[] = [];

  for (const [key, rawValue] of Object.entries(input.values)) {
    if (rawValue === null || rawValue === undefined || String(rawValue).trim() === '') {
      skippedNull.push(key);
      continue;
    }
    const nextValue = String(rawValue).trim();
    const existing = await queryOne<{
      cipher_confirmed_value: string | null;
      state: string;
      source_kind: string;
      revision: number;
    }>(
      client,
      `SELECT cipher_confirmed_value, state, source_kind, revision
       FROM student_fields WHERE application_id=$1 AND field_key=$2 FOR UPDATE`,
      [input.applicationId, key],
    );

    if (existing !== null && existing.cipher_confirmed_value !== null
        && ['CONFIRMED', 'SYNC_PENDING', 'SYNCED'].includes(existing.state)) {
      const currentValue = decryptField(existing.cipher_confirmed_value, input.fieldKey);
      if (normalizeCompare(currentValue) === normalizeCompare(nextValue)) {
        saved.push(key);
        continue;
      }
      if (SIGNIFICANT_CONFLICT_KEYS.has(key)) {
        await client.query(
          `UPDATE student_fields SET state='CONFLICT', updated_at=$3
           WHERE application_id=$1 AND field_key=$2`,
          [input.applicationId, key, input.now],
        );
        await client.query(
          `INSERT INTO audit_events
             (id, application_id, actor_kind, action, object_id, result_code, event_at)
           VALUES ($1,$2,'SYSTEM','FIELD_CONFLICT',$3,'STAFF_REVIEW',$4)`,
          [`audit:conflict:${randomUUID()}`, input.applicationId, key, input.now],
        );
        conflicts.push(key);
        continue;
      }
    }

    await client.query(
      `INSERT INTO student_fields
         (application_id, field_key, cipher_confirmed_value, state, source_document_id,
          source_kind, confirmation_id, revision, confirmed_at, updated_at)
       VALUES ($1,$2,$3,'CONFIRMED',$4,'STUDENT',$5,1,$6,$6)
       ON CONFLICT (application_id, field_key) DO UPDATE SET
         cipher_confirmed_value = EXCLUDED.cipher_confirmed_value,
         state = 'CONFIRMED',
         source_document_id = COALESCE(EXCLUDED.source_document_id, student_fields.source_document_id),
         source_kind = 'STUDENT',
         confirmation_id = EXCLUDED.confirmation_id,
         revision = student_fields.revision + 1,
         confirmed_at = EXCLUDED.confirmed_at,
         updated_at = EXCLUDED.updated_at`,
      [input.applicationId, key, encryptField(nextValue, input.fieldKey, input.keyVersion),
        input.documentId, input.confirmationId, input.now],
    );
    saved.push(key);
  }

  return { saved, conflicts, skippedNull };
}

export interface PassportReservationInput {
  readonly applicationId: string;
  readonly passportNumber: string;
  readonly issuingCountry: string;
  readonly fullName: string;
  readonly passportHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly now: string;
}

export interface PassportReservationResult {
  readonly status: 'RESERVED_NEW' | 'MATCHED_SAME_APP' | 'DUPLICATE_STAFF_REVIEW';
  readonly studentId?: string;
}

// Atomically reserves a student UUID + passport HMAC identity.
// Case-normalized while preserving leading zeros; duplicate passports from a
// different contact/application route to staff review without leaking any data.
export async function reserveOrMatchPassportIdentity(
  client: PoolClient,
  input: PassportReservationInput,
): Promise<PassportReservationResult> {
  const normalized = normalizePassportNumber(input.passportNumber);
  const lookupHmac = hmacHex(input.passportHmacKey, normalized);

  const existing = await queryOne<{ student_id: string; issuing_country: string; status: string }>(
    client,
    `SELECT student_id, issuing_country, status
     FROM passport_identities WHERE passport_lookup_hmac=$1 FOR UPDATE`,
    [lookupHmac],
  );

  if (existing !== null) {
    const app = await queryOne<{ student_id: string | null }>(
      client,
      `SELECT student_id FROM applications WHERE id=$1 FOR UPDATE`,
      [input.applicationId],
    );
    if (app?.student_id === existing.student_id) {
      return { status: 'MATCHED_SAME_APP', studentId: existing.student_id };
    }
    await client.query(
      `UPDATE applications SET paused=1, paused_reason='DUPLICATE_PASSPORT_REVIEW',
         revision=revision+1, updated_at=$2
       WHERE id=$1`,
      [input.applicationId, input.now],
    );
    await client.query(
      `INSERT INTO audit_events (id, application_id, actor_kind, action, result_code, event_at)
       VALUES ($1,$2,'SYSTEM','PASSPORT_DUPLICATE_COLLISION','STAFF_REVIEW',$3)`,
      [`audit:ppdup:${randomUUID()}`, input.applicationId, input.now],
    );
    return { status: 'DUPLICATE_STAFF_REVIEW' };
  }

  const studentId = `student:${randomUUID()}`;
  await client.query(
    `INSERT INTO students (id, cipher_confirmed_full_name, created_at, updated_at)
     VALUES ($1,$2,$3,$3)`,
    [studentId, encryptField(input.fullName, input.fieldKey, input.keyVersion), input.now],
  );
  await client.query(
    `INSERT INTO passport_identities
       (id, student_id, passport_lookup_hmac, cipher_passport_number, issuing_country, key_version, status, confirmed_at)
     VALUES ($1,$2,$3,$4,$5,$6,'CURRENT',$7)`,
    [`passport:${randomUUID()}`, studentId, lookupHmac,
      encryptField(normalized, input.fieldKey, input.keyVersion),
      input.issuingCountry, input.keyVersion, input.now],
  );
  return { status: 'RESERVED_NEW', studentId };
}

export interface ChangeFiltersInput {
  readonly applicationId: string;
  readonly degree: Degree;
  readonly visaType: VisaType;
  readonly country: string;
  readonly now: string;
}

// Regenerates requirements under checklist_revision + 1 when degree, visa, or
// country changes. Retains previously SAVED categories and reopens COMPLETE if
// new mandatory requirements are missing; never deletes permanent files.
export async function changeApplicationFilters(
  pool: Pool,
  input: ChangeFiltersInput,
): Promise<{ readonly checklistRevision: number; readonly reopened: boolean }> {
  return withTransaction(pool, async (client) => {
    const app = await queryOne<{ status: string; checklist_revision: number; onboarding_version: number; parents_permits: 'BOTH'|'FATHER'|'MOTHER'|'NEITHER'|null; sponsor_parts: string[]|null }>(
      client,
      `SELECT status, checklist_revision,onboarding_version,parents_permits,sponsor_parts FROM applications WHERE id=$1 FOR UPDATE`,
      [input.applicationId],
    );
    if (!app) throw new Error('APPLICATION_NOT_FOUND');

    const prevSaved = await client.query<{ category: string; status: string }>(
      `SELECT category, status FROM requirements
       WHERE application_id=$1 AND active=1 AND status IN ('SAVED','PARTIAL')`,
      [input.applicationId],
    );
    const preserved = new Map(prevSaved.rows.map((r) => [r.category, r.status]));

    const nextRevision = app.checklist_revision + 1;
    await client.query(
      `UPDATE requirements SET active=0 WHERE application_id=$1 AND active=1`,
      [input.applicationId],
    );

    const built = buildChecklist({ degree: input.degree, visaType: input.visaType, ...(app.onboarding_version === 2 ? { currentCountry:input.country,...(app.parents_permits ? { parents:app.parents_permits } : {}) } : {}) }, nextRevision);
    if (built.status !== 'READY') throw new Error('UNRESOLVED_FILTERS');
    await insertRequirements(client, input.applicationId, built.rules);

    for (const [category, status] of preserved.entries()) {
      if (app.onboarding_version === 2 && ['PARENTS_TRC','SPONSOR_DOCUMENTS'].includes(category)) continue;
      await client.query(
        `UPDATE requirements SET status=$3
         WHERE application_id=$1 AND category=$2 AND checklist_revision=$4 AND active=1`,
        [input.applicationId, category, status, nextRevision],
      );
    }

    const missing = await queryOne<{ count: string }>(
      client,
      `SELECT count(*)::text AS count FROM requirements
       WHERE application_id=$1 AND active=1 AND mandatory=1 AND status <> 'SAVED'`,
      [input.applicationId],
    );
    const reopened = app.status === 'COMPLETE' && Number(missing?.count ?? 0) > 0;
    const nextStatus = reopened ? 'COLLECTING' : app.status;

    await client.query(
      `UPDATE applications
       SET degree=$2, visa_type=$3, current_country=$4, checklist_revision=$5,
           status=$6, revision=revision+1, updated_at=$7
       WHERE id=$1`,
      [input.applicationId, input.degree, input.visaType, input.country, nextRevision, nextStatus, input.now],
    );
    await client.query(
      `INSERT INTO audit_events (id, application_id, actor_kind, action, result_code, event_at)
       VALUES ($1,$2,'SYSTEM','CHECKLIST_REVISED',$3,$4)`,
      [`audit:rev:${randomUUID()}`, input.applicationId, `rev:${nextRevision}`, input.now],
    );
    return { checklistRevision: nextRevision, reopened };
  });
}
