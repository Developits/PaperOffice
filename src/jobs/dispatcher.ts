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
  options: { readonly limit?: number; readonly republishAfterSeconds?: number } = {},
): Promise<number> {
  const limit = options.limit ?? 50;
  const due = await pool.query<{
    id: string; application_id: string | null; document_id: string | null; kind: string;
  }>(
    `SELECT id, application_id, document_id, kind FROM jobs
     WHERE state IN ('QUEUED','RETRY')
       AND (next_attempt_at IS NULL OR next_attempt_at <= now())
       AND (published_at IS NULL OR published_at < now() - ($2::integer * interval '1 second'))
     ORDER BY created_at, id
     LIMIT $1
     FOR UPDATE SKIP LOCKED`,
    [limit, options.republishAfterSeconds ?? 30],
  );
  let published = 0;
  for (const row of due.rows) {
    const operation = (['ingest', 'extract', 'sync', 'dispatch', 'reconcile'].includes(row.kind)
      ? row.kind : 'reconcile') as JobRef['operation'];
    await publishRef(boss, {
      jobId: row.id,
      applicationId: row.application_id,
      documentId: row.document_id,
      operation,
    });
    await pool.query('UPDATE jobs SET published_at=now() WHERE id=$1', [row.id]);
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
): Promise<void> {
  await boss.work(DOMAIN_QUEUE, async (jobs) => {
    for (const job of jobs) {
      await handleDomainJob(pool, job.data as JobRef, processor);
    }
  });
}
