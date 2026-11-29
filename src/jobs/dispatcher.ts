import { randomUUID } from 'node:crypto';
import type { PgBoss } from 'pg-boss';
import type { Pool } from 'pg';
import { claimJob, completeJob, failJob } from '../repositories/ledger.js';
import { withTransaction } from '../repositories/db.js';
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
  const limit = options.limit ?? 50;
  const republishAfterSeconds = options.republishAfterSeconds ?? 30;
  const maxAttempts = options.maxAttempts ?? 5;

  // Mark expired RUNNING or due RETRY jobs that exhausted attempts as DEAD so nothing is silently stranded.
  await pool.query(
    `UPDATE jobs SET state='DEAD', lease_token=NULL, lease_until=NULL,
       last_error_code=COALESCE(last_error_code, 'MAX_ATTEMPTS_EXHAUSTED'), updated_at=now()
     WHERE attempt_count >= $1
       AND ((state='RUNNING' AND lease_until <= now())
            OR (state='RETRY' AND (next_attempt_at IS NULL OR next_attempt_at <= now())))`,
    [maxAttempts],
  );

  const selected = await withTransaction(pool, async (client) => {
    const due = await client.query<{
      id: string; application_id: string | null; document_id: string | null; kind: string;
    }>(
      `SELECT id, application_id, document_id, kind FROM jobs
       WHERE attempt_count < $3
         AND (published_at IS NULL OR published_at < now() - ($2::integer * interval '1 second'))
         AND (
           (state IN ('QUEUED','RETRY')
             AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
           OR (state='RUNNING' AND lease_until <= now())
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
}) => Promise<void>;

export async function handleDomainJob(
  pool: Pool,
  ref: JobRef,
  processor: JobProcessor,
): Promise<boolean> {
  const leaseToken = randomUUID();
  const claimed = await withTransaction(pool, (client) => claimJob(client, {
    jobId: ref.jobId,
    leaseToken,
    leaseSeconds: 60,
    maxAttempts: 5,
  }));
  if (!claimed) return false;
  try {
    await processor({
      id: claimed.id,
      applicationId: claimed.application_id,
      documentId: claimed.document_id,
      kind: claimed.kind,
    });
    await withTransaction(pool, (client) => completeJob(client, claimed.id, leaseToken, 'processed'));
    return true;
  } catch (error) {
    const retryable = (error as { retryable?: boolean }).retryable !== false;
    await withTransaction(pool, (client) => failJob(
      client, claimed.id, leaseToken,
      (error as { code?: string }).code ?? 'PROCESSING_ERROR', retryable,
    ));
    return false;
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
