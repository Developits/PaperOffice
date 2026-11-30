import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { withTransaction } from '../repositories/db.js';
import { queryOne, type Queryable } from '../repositories/db.js';
import { encryptField } from '../security/encryption.js';
import { estimateCodiceFiscale, type CodiceFiscaleInput } from '../domain/codice-fiscale.js';

export const REQUIRED_CONTACT_FIELDS = ['mobile_number', 'email', 'present_address'] as const;

export interface FieldWrite {
  readonly applicationId: string;
  readonly fieldKey: string;
  readonly value: string;
  readonly fieldKeyBytes: Buffer;
  readonly now: string;
  readonly sourceKind?: 'STUDENT' | 'SHEETS_MANUAL' | 'STAFF' | 'DERIVED';
}

export async function saveField(pool: Queryable, input: FieldWrite): Promise<number> {
  const result = await pool.query<{ revision: number }>(
    `INSERT INTO student_fields
       (application_id, field_key, cipher_confirmed_value, state, source_kind, revision, confirmed_at, updated_at)
     VALUES ($1,$2,$3,'CONFIRMED',$4,1,$5,$5)
     ON CONFLICT (application_id, field_key) DO UPDATE SET
       cipher_confirmed_value=EXCLUDED.cipher_confirmed_value,
       state='CONFIRMED', source_kind=EXCLUDED.source_kind,
       revision=student_fields.revision+1, confirmed_at=EXCLUDED.confirmed_at,
       updated_at=EXCLUDED.updated_at
     RETURNING revision`,
    [input.applicationId, input.fieldKey,
      encryptField(input.value, input.fieldKeyBytes, 1), input.sourceKind ?? 'STUDENT', input.now],
  );
  return result.rows[0]?.revision ?? 0;
}

export async function requiredContactFieldsComplete(pool: Queryable, applicationId: string): Promise<boolean> {
  const app = await queryOne<{ onboarding_version: number; onboarding_step: string | null }>(pool, 'SELECT onboarding_version,onboarding_step FROM applications WHERE id=$1',[applicationId]);
  if (app?.onboarding_version === 2 && app.onboarding_step !== 'READY') return false;
  const row = await queryOne<{ count: string }>(
    pool,
    `SELECT count(*)::text AS count FROM student_fields
     WHERE application_id=$1 AND field_key = ANY($2::text[]) AND state IN ('CONFIRMED','SYNC_PENDING','SYNCED')`,
    [applicationId, [...REQUIRED_CONTACT_FIELDS]],
  );
  return Number(row?.count ?? 0) === REQUIRED_CONTACT_FIELDS.length;
}

export interface CfInputWithApplication extends CodiceFiscaleInput {
  readonly applicationId: string;
  readonly fieldKeyBytes: Buffer;
  readonly now: string;
}

// Non-blocking by design: insufficient or unverified inputs leave the field blank
// with a reason. The estimate is never presented as an officially issued code.
export async function storeEstimatedCodiceFiscale(
  pool: Queryable,
  input: CfInputWithApplication,
): Promise<{ readonly code: string | null; readonly status: string; readonly reason?: string }> {
  const estimate = estimateCodiceFiscale(input);
  await saveField(pool, {
    applicationId: input.applicationId,
    fieldKey: 'codice_fiscale',
    value: estimate.code ?? '',
    fieldKeyBytes: input.fieldKeyBytes,
    now: input.now,
    sourceKind: 'DERIVED',
  });
  await saveField(pool, {
    applicationId: input.applicationId,
    fieldKey: 'codice_fiscale_status',
    value: estimate.status,
    fieldKeyBytes: input.fieldKeyBytes,
    now: input.now,
    sourceKind: 'DERIVED',
  });
  if (estimate.reason !== undefined) {
    await saveField(pool, {
      applicationId: input.applicationId,
      fieldKey: 'codice_fiscale_reason',
      value: estimate.reason,
      fieldKeyBytes: input.fieldKeyBytes,
      now: input.now,
      sourceKind: 'DERIVED',
    });
  }
  return estimate;
}

// Trusted operational CLI only; the student/AI path cannot define sponsor requirements.
export async function defineSponsorRequirements(pool: Pool, applicationId: string, parts: readonly string[], reason: string): Promise<void> {
  if (!reason.trim() || !/^[A-Z0-9_]{1,100}$/.test(reason) || parts.length < 1 || parts.length > 20
      || new Set(parts).size !== parts.length || parts.some(p => !/^[A-Z][A-Z0-9_]{0,63}$/.test(p) || p.startsWith('STAFF_'))) throw new Error('INVALID_SPONSOR_DEFINITION');
  await withTransaction(pool,async client => {
    const app = await queryOne<{ visa_type: string }>(client,'SELECT visa_type FROM applications WHERE id=$1 FOR UPDATE',[applicationId]);
    if (app?.visa_type !== 'ITALY_WORK') throw new Error('NOT_WORK_APPLICANT');
    const updated = await client.query(`UPDATE requirements SET required_parts_json=$2,status='MISSING',exception_reason_code=$3,exception_at=now() WHERE application_id=$1 AND category='SPONSOR_DOCUMENTS' AND active=1`,[applicationId,JSON.stringify(parts),reason]);
    if (!updated.rowCount) throw new Error('SPONSOR_REQUIREMENT_NOT_READY');
    await client.query('UPDATE applications SET sponsor_parts=$2,revision=revision+1,updated_at=now() WHERE id=$1',[applicationId,JSON.stringify(parts)]);
    await client.query(`INSERT INTO audit_events(id,application_id,actor_kind,action,result_code,event_at) VALUES($1,$2,'STAFF','SPONSOR_REQUIREMENTS_DEFINED',$3,now())`,[`audit:sponsor:${randomUUID()}`,applicationId,reason]);
  });
}
