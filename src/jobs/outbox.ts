import type { Pool } from 'pg';
import { pilotRecipientAllowed } from '../security/live-pilot.js';
import { decryptField } from '../security/encryption.js';
import type { WhatsAppGateway } from '../adapters/whatsapp.js';

export interface DispatchConfig {
  readonly livePilotWaAllowlist?: string;
  readonly fieldKey: Buffer;
  readonly approvedTemplates: readonly string[];
  readonly serviceWindowHours: number;
  readonly maxAttempts?: number;
  readonly now: Date;
}

export interface DispatchResult {
  sent: number;
  unknown: number;
  suppressed: number;
  cancelled: number;
}

const GATED_STATUSES = ['AWAITING_OWNER_APPROVAL', 'AWAITING_PHONE_LINK', 'PASSPORT_SYNCING', 'PASSPORT_RECOVERY'];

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
  const maxAttempts = config.maxAttempts ?? 5;
  const queued = await pool.query<{
    id: string; contact_id: string; application_id: string | null;
    recipient_role: 'STUDENT' | 'ADMIN'; message_kind: string; cipher_minimal_payload: string;
    cipher_meta: string | null;
    expected_batch_generation: number | null; attempt_count: number;
    cipher_wa_address: string | null; last_inbound_at: Date | null;
  }>(
    `SELECT o.id, o.contact_id, o.application_id, o.recipient_role, o.message_kind,
            o.cipher_minimal_payload, o.cipher_meta, o.expected_batch_generation, o.attempt_count,
            c.cipher_wa_address, c.last_inbound_at
     FROM outbox o
     JOIN contacts c ON c.id = o.contact_id
     WHERE o.state IN ('QUEUED','RETRY')
       AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= $1)
     ORDER BY o.created_at, o.id`,
    [config.now],
  );

  for (const row of queued.rows) {
    if (row.attempt_count >= maxAttempts) {
      const dead = await pool.query(
        `UPDATE outbox SET state='CANCELLED', last_error_code='MAX_RETRIES_EXCEEDED', updated_at=$2
         WHERE id=$1 AND state IN ('QUEUED','RETRY')`,
        [row.id, config.now],
      );
      if ((dead.rowCount ?? 0) > 0) result.cancelled += 1;
      continue;
    }
    const toWaAddress = safeDecryptWaAddress(row.cipher_wa_address, config.fieldKey, config.livePilotWaAllowlist ? '' : row.contact_id);
    if (!pilotRecipientAllowed(config.livePilotWaAllowlist, toWaAddress)) {
      const cancelled = await pool.query(
        `UPDATE outbox SET state='CANCELLED', last_error_code='LIVE_PILOT_BLOCKED', updated_at=$2
         WHERE id=$1 AND state IN ('QUEUED','RETRY')`,
        [row.id, config.now],
      );
      if ((cancelled.rowCount ?? 0) > 0) result.cancelled += 1;
      continue;
    }
    if (row.application_id !== null) {
      const app = await pool.query<{ status: string; batch_generation: number; paused: number }>(
        'SELECT status, batch_generation, paused FROM applications WHERE id=$1', [row.application_id],
      );
      const state = app.rows[0];
      if (!state) continue;
      if (row.recipient_role === 'STUDENT' && state.paused === 1) {
        result.suppressed += 1;
        continue;
      }
      const recovery = state.status === 'PASSPORT_RECOVERY' && ['PASSPORT_RECOVERY_REQUEST','REVIEW_PREVIEW','PASSPORT_NEEDS_CLARIFICATION','REQUEST_SENSITIVE_CONSENT','CONSENT_GRANTED'].includes(row.message_kind)
        && (await pool.query(`SELECT 1 FROM applications WHERE id=$1 AND owner_id IS NOT NULL AND owner_approved_at IS NOT NULL`,[row.application_id])).rowCount === 1;
      const neutralGateAck = (state.status === 'AWAITING_OWNER_APPROVAL' && row.message_kind === 'OWNER_GATE_WAITING')
        || (state.status === 'AWAITING_PHONE_LINK' && row.message_kind === 'PHONE_LINK_WAITING');
      if (row.recipient_role === 'STUDENT' && GATED_STATUSES.includes(state.status) && !recovery && !neutralGateAck) {
        const cancelled = await pool.query(
          `UPDATE outbox SET state='CANCELLED', updated_at=$2
           WHERE id=$1 AND state IN ('QUEUED','RETRY')`, [row.id, config.now],
        );
        if ((cancelled.rowCount ?? 0) > 0) result.cancelled += 1;
        continue;
      }
      if (row.expected_batch_generation !== null && row.expected_batch_generation !== state.batch_generation) {
        const cancelled = await pool.query(
          `UPDATE outbox SET state='CANCELLED', updated_at=$2
           WHERE id=$1 AND state IN ('QUEUED','RETRY')`, [row.id, config.now],
        );
        if ((cancelled.rowCount ?? 0) > 0) result.cancelled += 1;
        continue;
      }
    }

    if (row.recipient_role === 'STUDENT' && !config.approvedTemplates.includes(row.message_kind)) {
      const last = row.last_inbound_at;
      const hours = last === null || last === undefined
        ? Number.POSITIVE_INFINITY
        : (config.now.getTime() - last.getTime()) / 3_600_000;
      if (hours > config.serviceWindowHours) {
        const delayed = await pool.query(
          `UPDATE outbox SET next_attempt_at=$2, last_attempt_at=$2, updated_at=$2
           WHERE id=$1 AND state IN ('QUEUED','RETRY')`,
          [row.id, new Date(config.now.getTime() + 3_600_000)],
        );
        if ((delayed.rowCount ?? 0) > 0) result.suppressed += 1;
        continue;
      }
    }

    const text = decryptField(row.cipher_minimal_payload, config.fieldKey);
    let meta: {
      buttons?: readonly { readonly id: string; readonly title: string }[];
      template?: { readonly name: string; readonly languageCode: 'en' | 'bn'; readonly parameters?: readonly string[] };
    } = {};
    if (row.cipher_meta) {
      try {
        meta = JSON.parse(decryptField(row.cipher_meta, config.fieldKey)) as typeof meta;
      } catch {
        // Ignore malformed optional metadata; fall back to plain text.
      }
    }

    // Atomically claim the row so concurrent worker/scheduler loops cannot double-send.
    const claimed = await pool.query<{ attempt_count: number }>(
      `UPDATE outbox SET state='SENDING', last_attempt_at=$2, attempt_count=attempt_count+1, updated_at=$2
       WHERE id=$1 AND state IN ('QUEUED','RETRY')
         AND (next_attempt_at IS NULL OR next_attempt_at <= $2)
         AND attempt_count < $3
       RETURNING attempt_count`,
      [row.id, config.now, maxAttempts],
    );
    if ((claimed.rowCount ?? 0) === 0) continue;
    const attempts = claimed.rows[0]?.attempt_count ?? maxAttempts;
    try {
      const response = await gateway.send({
        recipientRole: row.recipient_role,
        contactId: row.contact_id,
        toWaAddress,
        kind: row.message_kind,
        text,
        ...(meta.buttons ? { buttons: meta.buttons } : {}),
        ...(meta.template ? { template: meta.template } : {}),
      });
      await pool.query(
        `UPDATE outbox SET state=$2, provider_message_id=$3, updated_at=$4 WHERE id=$1 AND state='SENDING'`,
        [row.id, response.state, response.providerMessageId, config.now],
      );
      if (response.state === 'UNKNOWN') result.unknown += 1;
      else result.sent += 1;
    } catch {
      const exhausted = attempts >= maxAttempts;
      await pool.query(
        `UPDATE outbox SET state=$2, next_attempt_at=$3, last_error_code=$4,
           updated_at=$5 WHERE id=$1 AND state='SENDING'`,
        [
          row.id,
          exhausted ? 'CANCELLED' : 'RETRY',
          exhausted ? null : new Date(config.now.getTime() + 60_000),
          exhausted ? 'PROVIDER_UNAVAILABLE_EXHAUSTED' : 'PROVIDER_UNAVAILABLE',
          config.now,
        ],
      );
      if (exhausted) result.cancelled += 1;
    }
  }
  return result;
}

export async function applyProviderStatus(
  pool: Pool,
  providerMessageId: string,
  status: string,
  config?: Pick<DispatchConfig, 'fieldKey' | 'livePilotWaAllowlist'>,
): Promise<boolean> {
  let allowedIds: string[] | null = null;
  if (config?.livePilotWaAllowlist) {
    const matches = await pool.query<{ id: string; cipher_wa_address: string | null }>(
      `SELECT o.id, c.cipher_wa_address FROM outbox o
       JOIN contacts c ON c.id=o.contact_id WHERE o.provider_message_id=$1`,
      [providerMessageId],
    );
    allowedIds = matches.rows.filter((row) => pilotRecipientAllowed(
      config.livePilotWaAllowlist, safeDecryptWaAddress(row.cipher_wa_address, config.fieldKey, ''),
    )).map((row) => row.id);
    if (allowedIds.length === 0) return false;
  }
  if (status === 'sent' || status === 'delivered' || status === 'read') {
    const result = await pool.query(
      `UPDATE outbox SET state='SENT', updated_at=now()
       WHERE provider_message_id=$1 AND state='UNKNOWN'
         AND ($2::text[] IS NULL OR id=ANY($2::text[]))`, [providerMessageId, allowedIds],
    );
    return (result.rowCount ?? 0) > 0;
  }
  if (status === 'enqueued' || status === 'pending') {
    const result = await pool.query(
      `UPDATE outbox SET updated_at=now()
       WHERE provider_message_id=$1 AND state IN ('UNKNOWN','SENT')
         AND ($2::text[] IS NULL OR id=ANY($2::text[]))`, [providerMessageId, allowedIds],
    );
    return (result.rowCount ?? 0) > 0;
  }
  if (status === 'failed') {
    const result = await pool.query(
      `UPDATE outbox SET state='RETRY', next_attempt_at=now(), last_error_code='PROVIDER_FAILED',
         provider_message_id=NULL, updated_at=now()
       WHERE provider_message_id=$1 AND state='UNKNOWN'
         AND ($2::text[] IS NULL OR id=ANY($2::text[]))`, [providerMessageId, allowedIds],
    );
    return (result.rowCount ?? 0) > 0;
  }
  return false;
}
