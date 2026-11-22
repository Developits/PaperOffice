import { randomUUID } from 'node:crypto';
import { queryOne, type Queryable } from '../repositories/db.js';

// Local demonstration notice. Production must publish an owner/counsel-approved
// version and record its exact version string with every grant.
export const PRIVACY_NOTICE_VERSION = 'pn-synthetic-v1';
export const SENSITIVE_MEDIA_PURPOSE = 'SENSITIVE_MEDIA';

export interface IntakeDecisionInput {
  readonly featureEnabled: boolean;
  readonly consentValid: boolean;
  readonly privacyAcked: boolean;
}

// Consent is necessary but never sufficient: the provider-policy gate stays closed
// until written Meta permission and privacy/legal approval exist.
export function sensitiveIntakeAllowed(input: IntakeDecisionInput): boolean {
  return input.featureEnabled && input.consentValid && input.privacyAcked;
}

export interface ConsentInput {
  readonly applicationId: string;
  readonly contactId: string;
  readonly noticeVersion?: string;
  readonly now: string;
}

export async function grantSensitiveMediaConsent(client: Queryable, input: ConsentInput): Promise<void> {
  await client.query(
    `UPDATE consent_records SET state='WITHDRAWN', withdrawn_at=$4
     WHERE application_id=$1 AND contact_id=$2 AND purpose=$3 AND state='GRANTED'`,
    [input.applicationId, input.contactId, SENSITIVE_MEDIA_PURPOSE, input.now],
  );
  await client.query(
    `INSERT INTO consent_records
       (id, application_id, contact_id, purpose, notice_version, state, granted_at, created_at)
     VALUES ($1,$2,$3,$4,$5,'GRANTED',$6,$6)`,
    [randomUUID(), input.applicationId, input.contactId, SENSITIVE_MEDIA_PURPOSE,
      input.noticeVersion ?? PRIVACY_NOTICE_VERSION, input.now],
  );
}

export async function withdrawSensitiveMediaConsent(client: Queryable, input: ConsentInput): Promise<void> {
  await client.query(
    `UPDATE consent_records SET state='WITHDRAWN', withdrawn_at=$4
     WHERE application_id=$1 AND contact_id=$2 AND purpose=$3 AND state='GRANTED'`,
    [input.applicationId, input.contactId, SENSITIVE_MEDIA_PURPOSE, input.now],
  );
}

export async function hasValidSensitiveMediaConsent(client: Queryable, input: {
  readonly applicationId: string; readonly contactId: string;
}): Promise<boolean> {
  const row = await queryOne<{ count: string }>(
    client,
    `SELECT count(*)::text AS count FROM consent_records
     WHERE application_id=$1 AND contact_id=$2 AND purpose=$3 AND state='GRANTED'`,
    [input.applicationId, input.contactId, SENSITIVE_MEDIA_PURPOSE],
  );
  return Number(row?.count ?? 0) > 0;
}

export async function privacyAcknowledged(client: Queryable, applicationId: string): Promise<boolean> {
  const row = await queryOne<{ ok: boolean }>(
    client,
    `SELECT (privacy_ack_at IS NOT NULL) AS ok FROM applications WHERE id=$1`, [applicationId],
  );
  return row?.ok === true;
}
