import type { PoolClient } from 'pg';
import { encryptField } from '../security/encryption.js';
import { enqueueJob } from './ledger.js';

export interface AcceptInboundInput {
  readonly messageId: string;
  readonly contactId: string;
  readonly applicationId: string | null;
  readonly kind: string;
  readonly summary: string;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly now: string;
  readonly jobId: string;
  readonly jobKind: string;
}

// One transaction: durable inbox record plus authoritative app job.
// Duplicate provider message IDs are a no-op, not a second job.
export async function acceptInbound(
  client: PoolClient,
  input: AcceptInboundInput,
): Promise<boolean> {
  const inserted = await client.query(
    `INSERT INTO inbound_messages
       (id, contact_id, application_id, kind, cipher_minimal_event, received_at, processing_state, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6::timestamptz,'QUEUED',$6::timestamptz + interval '7 days')
     ON CONFLICT (id) DO NOTHING`,
    [input.messageId, input.contactId, input.applicationId, input.kind,
      encryptField(input.summary, input.fieldKey, input.keyVersion), input.now],
  );
  if ((inserted.rowCount ?? 0) === 0) return false;
  await enqueueJob(client, {
    id: input.jobId,
    idempotencyKey: `inbound:${input.messageId}`,
    applicationId: input.applicationId,
    kind: input.jobKind,
  });
  return true;
}

export async function inboxState(
  client: PoolClient,
  messageId: string,
): Promise<string | null> {
  const row = await client.query<{ processing_state: string }>(
    'SELECT processing_state FROM inbound_messages WHERE id=$1', [messageId],
  );
  return row.rows[0]?.processing_state ?? null;
}
