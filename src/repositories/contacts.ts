import type { PoolClient } from 'pg';
import { queryOne } from './db.js';
import { hmacHex } from '../security/hmac.js';
import { encryptField } from '../security/encryption.js';

export interface ContactLookup {
  readonly waAddress: string;
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly now: string;
}

// A WhatsApp number identifies a messaging contact, never a student identity.
export async function findOrCreateContact(client: PoolClient, input: ContactLookup): Promise<string> {
  const lookup = hmacHex(input.waHmacKey, input.waAddress);
  const created = await queryOne<{ id: string }>(
    client,
    `INSERT INTO contacts (id, wa_lookup_hmac, cipher_wa_address, created_at, updated_at)
     VALUES ('contact:' || gen_random_uuid()::text, $1, $2, $3, $3)
     ON CONFLICT (wa_lookup_hmac) DO NOTHING
     RETURNING id`,
    [lookup, encryptField(input.waAddress, input.fieldKey, input.keyVersion), input.now],
  );
  if (created) return created.id;
  const existing = await queryOne<{ id: string }>(
    client, 'SELECT id FROM contacts WHERE wa_lookup_hmac=$1', [lookup],
  );
  if (!existing) throw new Error('CONTACT_LOOKUP_FAILED');
  return existing.id;
}

export async function isAuthorizedForApplication(
  client: PoolClient,
  contactId: string,
  applicationId: string,
): Promise<boolean> {
  const row = await queryOne<{ ok: boolean }>(
    client,
    `SELECT (authorization_state='AUTHORIZED') AS ok FROM contact_applications
     WHERE contact_id=$1 AND application_id=$2`,
    [contactId, applicationId],
  );
  return row?.ok === true;
}

export async function selectedApplication(
  client: PoolClient,
  contactId: string,
): Promise<string | null> {
  const row = await queryOne<{ selected_application_id: string | null }>(
    client, 'SELECT selected_application_id FROM conversations WHERE contact_id=$1', [contactId],
  );
  return row?.selected_application_id ?? null;
}

export async function recordInboundActivity(
  client: PoolClient,
  contactId: string,
  applicationId: string | null,
  now: string,
): Promise<void> {
  await client.query('UPDATE contacts SET last_inbound_at=$2, updated_at=$2 WHERE id=$1', [contactId, now]);
  if (applicationId !== null) {
    await client.query(
      'UPDATE applications SET last_activity_at=$2, updated_at=$2 WHERE id=$1', [applicationId, now],
    );
  }
}

export async function setReminderOptIn(
  client: PoolClient,
  contactId: string,
  applicationId: string,
  optedIn: boolean,
  now: string,
): Promise<void> {
  await client.query(
    `UPDATE contact_applications SET reminder_opt_in=$3,
       reminder_opt_in_at=CASE WHEN $3=1 THEN $4 ELSE reminder_opt_in_at END
     WHERE contact_id=$1 AND application_id=$2`,
    [contactId, applicationId, optedIn ? 1 : 0, now],
  );
}
