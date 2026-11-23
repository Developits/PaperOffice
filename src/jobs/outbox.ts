import type { Pool } from 'pg';
import { decryptField } from '../security/encryption.js';
import type { WhatsAppGateway } from '../adapters/whatsapp.js';

export interface DispatchConfig {
  readonly fieldKey: Buffer;
  readonly approvedTemplates: readonly string[];
  readonly serviceWindowHours: number;
  readonly now: Date;
}

export interface DispatchResult {
  sent: number;
  unknown: number;
  suppressed: number;
  cancelled: number;
}

const GATED_STATUSES = ['AWAITING_OWNER_APPROVAL', 'PASSPORT_SYNCING', 'PASSPORT_RECOVERY'];

function safeDecryptWaAddress(cipher: string | null | undefined, fieldKey: Buffer, fallback: string): string {
  if (!cipher) return fallback;
  try {
    return decryptField(cipher, fieldKey);
  } catch {
    return fallback;
  }
}

// Reconciles stale SENDING rows (e.g. after a worker crash mid-HTTP-call) to UNKNOWN
// so they are never blindly resent without status reconciliation.
export async function recoverStaleSendingOutbox(pool: Pool, staleAfterSeconds = 120): Promise<number> {
  const result = await pool.query(
    `UPDATE outbox SET state='UNKNOWN', updated_at=now()
     WHERE state='SENDING'
       AND updated_at < now() - ($1::integer * interval '1 second')`,
    [staleAfterSeconds],
  );
  return result.rowCount ?? 0;
}

// The gate is rechecked immediately before every send, including items that
// were queued before the gate opened. Ambiguous provider results are never retried.
export async function dispatchOutbox(
  pool: Pool,
  gateway: WhatsAppGateway,
  config: DispatchConfig,
): Promise<DispatchResult> {
  const result: DispatchResult = { sent: 0, unknown: 0, suppressed: 0, cancelled: 0 };
  const queued = await pool.query<{
    id: string; contact_id: string; application_id: string | null;
    recipient_role: 'STUDENT' | 'ADMIN'; message_kind: string; cipher_minimal_payload: string;
    expected_batch_generation: number | null;
    cipher_wa_address: string | null; last_inbound_at: Date | null;
  }>(
    `SELECT o.id, o.contact_id, o.application_id, o.recipient_role, o.message_kind,
            o.cipher_minimal_payload, o.expected_batch_generation,
            c.cipher_wa_address, c.last_inbound_at
     FROM outbox o
     JOIN contacts c ON c.id = o.contact_id
     WHERE o.state IN ('QUEUED','RETRY')
       AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= $1)
     ORDER BY o.created_at, o.id`,
    [config.now],
  );

  for (const row of queued.rows) {
    if (row.application_id !== null) {
      const app = await pool.query<{ status: string; batch_generation: number }>(
        'SELECT status, batch_generation FROM applications WHERE id=$1', [row.application_id],
      );
      const state = app.rows[0];
      if (!state) continue;
      if (row.recipient_role === 'STUDENT' && GATED_STATUSES.includes(state.status)) {
        await pool.query(
          `UPDATE outbox SET state='CANCELLED', updated_at=$2 WHERE id=$1`, [row.id, config.now],
        );
        result.cancelled += 1;
        continue;
      }
      if (row.expected_batch_generation !== null && row.expected_batch_generation !== state.batch_generation) {
        await pool.query(
          `UPDATE outbox SET state='CANCELLED', updated_at=$2 WHERE id=$1`, [row.id, config.now],
        );
        result.cancelled += 1;
        continue;
      }
    }

    if (row.recipient_role === 'STUDENT' && !config.approvedTemplates.includes(row.message_kind)) {
      const last = row.last_inbound_at;
      const hours = last === null || last === undefined
        ? Number.POSITIVE_INFINITY
        : (config.now.getTime() - last.getTime()) / 3_600_000;
      if (hours > config.serviceWindowHours) {
        await pool.query(
          `UPDATE outbox SET next_attempt_at=$2, last_attempt_at=$2, updated_at=$2 WHERE id=$1`,
          [row.id, new Date(config.now.getTime() + 3_600_000)],
        );
        result.suppressed += 1;
        continue;
      }
    }

    const text = decryptField(row.cipher_minimal_payload, config.fieldKey);
    const toWaAddress = safeDecryptWaAddress(row.cipher_wa_address, config.fieldKey, row.contact_id);
    await pool.query(
      `UPDATE outbox SET state='SENDING', last_attempt_at=$2, attempt_count=attempt_count+1, updated_at=$2
       WHERE id=$1`, [row.id, config.now],
    );
    try {
      const response = await gateway.send({
        recipientRole: row.recipient_role,
        contactId: row.contact_id,
        toWaAddress,
        kind: row.message_kind,
        text,
      });
      await pool.query(
        `UPDATE outbox SET state=$2, provider_message_id=$3, updated_at=$4 WHERE id=$1`,
        [row.id, response.state, response.providerMessageId, config.now],
      );
      if (response.state === 'UNKNOWN') result.unknown += 1;
      else result.sent += 1;
    } catch {
      await pool.query(
        `UPDATE outbox SET state='RETRY', next_attempt_at=$2, last_error_code='PROVIDER_UNAVAILABLE',
           updated_at=$2 WHERE id=$1`,
        [row.id, new Date(config.now.getTime() + 60_000)],
      );
    }
  }
  return result;
}

export async function applyProviderStatus(
  pool: Pool,
  providerMessageId: string,
  status: string,
): Promise<boolean> {
  if (status === 'sent' || status === 'delivered' || status === 'read') {
    const result = await pool.query(
      `UPDATE outbox SET state='SENT', updated_at=now()
       WHERE provider_message_id=$1 AND state='UNKNOWN'`, [providerMessageId],
    );
    return (result.rowCount ?? 0) > 0;
  }
  if (status === 'enqueued' || status === 'pending') {
    const result = await pool.query(
      `UPDATE outbox SET updated_at=now()
       WHERE provider_message_id=$1 AND state IN ('UNKNOWN','SENT')`, [providerMessageId],
    );
    return (result.rowCount ?? 0) > 0;
  }
  if (status === 'failed') {
    const result = await pool.query(
      `UPDATE outbox SET state='RETRY', next_attempt_at=now(), last_error_code='PROVIDER_FAILED',
         provider_message_id=NULL, updated_at=now()
       WHERE provider_message_id=$1 AND state='UNKNOWN'`, [providerMessageId],
    );
    return (result.rowCount ?? 0) > 0;
  }
  return false;
}
