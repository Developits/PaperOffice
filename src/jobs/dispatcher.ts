import { executionOwnership, ownershipLost, type ExecutionOwnership } from './execution.js';
import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import type { Pool } from 'pg';
import { claimJob, completeJob, failJob } from '../repositories/ledger.js';
import { withTransaction } from '../repositories/db.js';
import { redactError } from '../security/redaction.js';
import { observeLatency, recordErrorCode } from '../security/metrics.js';
import { DOMAIN_QUEUE } from './boss.js';

export { DOMAIN_QUEUE };

export interface JobRef {
  readonly jobId: string;
  readonly applicationId?: string | null;
  readonly documentId?: string | null;
  readonly expectedRevision?: number;
  readonly operation: 'ingest' | 'extract' | 'sync' | 'dispatch' | 'reconcile';
}

export async function publishRef(boss: PgBoss, ref: JobRef): Promise<void> {
  await boss.send(DOMAIN_QUEUE, ref, { retryLimit: 5, retryDelay: 5 });
}

// The ledger is authoritative. Opaque refs only wake workers; republishing is
// harmless because the handler claims the app job with an atomic fenced lease.
export async function recoverDueJobs(
  pool: Pool,
  boss: PgBoss,
  options: { readonly limit?: number; readonly republishAfterSeconds?: number; readonly maxAttempts?: number } = {},
): Promise<number> {
  await pool.query(`UPDATE jobs SET state='DEAD', last_error_code='PROVIDER_OUTCOME_UNCERTAIN',
    lease_token=NULL, lease_until=NULL, updated_at=now()
    WHERE state='RUNNING' AND lease_until<=clock_timestamp() AND provider_pending`);
  const limit = options.limit ?? 50;
  const republishAfterSeconds = options.republishAfterSeconds ?? 30;
  const maxAttempts = options.maxAttempts ?? 5;

  // Mark expired RUNNING or due RETRY jobs that exhausted attempts as DEAD so nothing is silently stranded.
  await pool.query(
    `UPDATE jobs SET state='DEAD', lease_token=NULL, lease_until=NULL,
       last_error_code=COALESCE(last_error_code, 'MAX_ATTEMPTS_EXHAUSTED'), updated_at=now()
     WHERE attempt_count >= $1
       AND NOT provider_pending
       AND ((state='RUNNING' AND lease_until <= clock_timestamp())
            OR (state='RETRY' AND (next_attempt_at IS NULL OR next_attempt_at <= clock_timestamp())))`,
    [maxAttempts],
  );

  const selected = await withTransaction(pool, async (client) => {
    const due = await client.query<{
      id: string; application_id: string | null; document_id: string | null; kind: string;
    }>(
      `SELECT id, application_id, document_id, kind FROM jobs
       WHERE attempt_count < $3
         AND NOT provider_pending
         AND (published_at IS NULL OR published_at < now() - ($2::integer * interval '1 second'))
         AND (
           (state IN ('QUEUED','RETRY')
             AND (next_attempt_at IS NULL OR next_attempt_at <= clock_timestamp()))
           OR (state='RUNNING' AND lease_until <= clock_timestamp())
         )
         AND NOT (
           kind = 'extract'
           AND document_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM jobs other
             WHERE other.document_id = jobs.document_id
               AND other.kind = 'extract'
               AND (other.provider_pending OR (other.id <> jobs.id AND other.state = 'RUNNING' AND other.lease_until > clock_timestamp()))
           )
         )
       ORDER BY created_at, id
       LIMIT $1
       FOR UPDATE SKIP LOCKED`,
      [limit, republishAfterSeconds, maxAttempts],
    );
    for (const row of due.rows) {
      await client.query(
        `UPDATE jobs SET published_at=now(),
           lease_until=CASE WHEN state='RUNNING' THEN lease_until ELSE lease_until END
         WHERE id=$1`,
        [row.id],
      );
    }
    return due.rows;
  });

  let published = 0;
  for (const row of selected) {
    const operation = (['ingest', 'extract', 'sync', 'dispatch', 'reconcile'].includes(row.kind)
      ? row.kind : 'reconcile') as JobRef['operation'];
    await publishRef(boss, {
      jobId: row.id,
      applicationId: row.application_id,
      documentId: row.document_id,
      operation,
    });
    published += 1;
  }
  return published;
}

export type JobProcessor = (job: {
  id: string;
  applicationId: string | null;
  documentId: string | null;
  kind: string;
  execution?: ExecutionOwnership;
}) => Promise<void>;

export async function handleDomainJob(
  pool: Pool,
  ref: JobRef,
  processor: JobProcessor,
  options: { readonly leaseSeconds?: number; readonly heartbeatMs?: number } = {},
): Promise<boolean> {
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) => claimJob(client, {
    jobId: ref.jobId,
    leaseToken,
    leaseSeconds: options.leaseSeconds ?? 60,
    maxAttempts: 5,
  }));
  if (!claimed) return false;
  let stopped = false;
  let lost = false;
  const execution = executionOwnership(pool, claimed.id, leaseToken, () => lost);
  let heartbeat: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    heartbeat = heartbeat.then(async () => {
      if (stopped) return;
      const renewed = await pool.query(`UPDATE jobs SET lease_until=clock_timestamp()+($3::integer * interval '1 second'), updated_at=clock_timestamp()
        WHERE id=$1 AND lease_token=$2 AND state='RUNNING' AND lease_until>clock_timestamp()`,
      [claimed.id, leaseToken, options.leaseSeconds ?? 60]);
      if (renewed.rowCount !== 1) { lost = true; stopped = true; }
    }).catch(() => { lost = true; stopped = true; });
  }, options.heartbeatMs ?? 10_000);
  timer.unref();
  const startedAt = Date.now();
  try {
    await processor({
      id: claimed.id,
      applicationId: claimed.application_id,
      documentId: claimed.document_id,
      kind: claimed.kind,
      execution,
    });
    await execution.assert();
    const completed = await withTransaction(pool, (client) => completeJob(client, claimed.id, leaseToken, 'processed'));
    if (!completed) throw ownershipLost();
    observeLatency(`job.${claimed.kind}.ms`, Date.now() - startedAt);
    return true;
  } catch (error) {
    const errObj = error !== null && typeof error === 'object'
      ? (error as { retryable?: unknown; code?: unknown; status?: unknown })
      : null;
    const retryable = errObj?.retryable !== false;
    const code = typeof errObj?.code === 'string' && errObj.code.length > 0 ? errObj.code : 'PROCESSING_ERROR';
    observeLatency(`job.${claimed.kind}.ms`, Date.now() - startedAt);
    recordErrorCode(`job.${claimed.kind}`, code);
    const statusSuffix = typeof errObj?.status === 'number' && Number.isFinite(errObj.status)
      ? ` (status=${errObj.status})`
      : '';
    console.error(`job ${claimed.id} (${claimed.kind}) failed [${redactError(code)}]${statusSuffix}: ${redactError(error)}`);
    await withTransaction(pool, (client) => failJob(
      client, claimed.id, leaseToken,
      code, retryable,
    ));
    return false;
  } finally {
    stopped = true;
    clearInterval(timer);
    await heartbeat;
  }
}

export async function registerDomainWorker(
  boss: PgBoss,
  pool: Pool,
  processor: JobProcessor,
  options: { readonly localConcurrency?: number } = {},
): Promise<void> {
  const localConcurrency = Math.max(1, options.localConcurrency ?? 1);
  await boss.work(DOMAIN_QUEUE, { batchSize: 1, localConcurrency }, async (jobs) => {
    for (const job of jobs) {
      await handleDomainJob(pool, job.data as JobRef, processor);
    }
  });
}
