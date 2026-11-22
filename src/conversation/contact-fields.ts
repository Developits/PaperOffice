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
