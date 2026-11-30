import { randomUUID } from 'node:crypto';
import type { PoolClient, QueryResultRow } from 'pg';
import { queryOne } from './db.js';

export interface JobRecord extends QueryResultRow {
  id: string;
  idempotency_key: string;
  application_id: string | null;
  document_id: string | null;
  kind: string;
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'RETRY' | 'DEAD';
  checkpoint: string | null;
  attempt_count: number;
  lease_token: string | null;
  lease_until: Date | null;
  next_attempt_at: Date | null;
  last_error_code: string | null;
}

export interface EnqueueJobInput {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly applicationId?: string | null;
  readonly documentId?: string | null;
  readonly kind: string;
}

export async function enqueueJob(client: PoolClient, input: EnqueueJobInput): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO jobs (id, idempotency_key, application_id, document_id, kind, state, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,'QUEUED',now(),now())
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [input.id, input.idempotencyKey, input.applicationId ?? null, input.documentId ?? null, input.kind],
  );
  return (result.rowCount ?? 0) > 0;
}

export interface ClaimJobInput {
  readonly leaseToken: string;
  readonly leaseSeconds: number;
  readonly maxAttempts: number;
  readonly jobId?: string;
}

export async function claimJob(client: PoolClient, input: ClaimJobInput): Promise<JobRecord | null> {
  // Extraction refs may have different job IDs (e.g. post-gate replay). Serialize
  // admission on the document as well as fencing the individual job token.
  let targetId = input.jobId ?? null;
  if (targetId) {
    const target = await queryOne<{ document_id: string | null; kind: string }>(client,
      'SELECT document_id,kind FROM jobs WHERE id=$1', [targetId]);
    if (target?.kind === 'extract' && target.document_id) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('extract:' || $1::text,0))", [target.document_id]);
      const active = await client.query(`SELECT id FROM jobs WHERE document_id=$1 AND kind='extract'
        AND (provider_pending OR (id<>$2 AND state='RUNNING' AND lease_until>clock_timestamp())) LIMIT 1`,
      [target.document_id, targetId]);
      if (active.rowCount) return null;
    }
  } else {
    const picked = await queryOne<{ id: string; document_id: string | null; kind: string }>(
      client,
      `SELECT id, document_id, kind FROM jobs j
       WHERE ((j.state IN ('QUEUED','RETRY') AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= clock_timestamp()))
              OR (j.state='RUNNING' AND j.lease_until <= clock_timestamp()))
         AND NOT j.provider_pending
         AND j.attempt_count < $1
         AND NOT (
           j.kind = 'extract'
           AND j.document_id IS NOT NULL
           AND EXISTS (
             SELECT 1 FROM jobs other
             WHERE other.document_id = j.document_id
               AND other.kind = 'extract'
               AND (other.provider_pending OR (other.id <> j.id AND other.state = 'RUNNING' AND other.lease_until > clock_timestamp()))
           )
         )
       ORDER BY j.created_at, j.id
       LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [input.maxAttempts],
    );
    if (!picked) return null;
    targetId = picked.id;
    if (picked.kind === 'extract' && picked.document_id) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('extract:' || $1::text,0))", [picked.document_id]);
      const active = await client.query(`SELECT id FROM jobs WHERE document_id=$1 AND kind='extract'
        AND (provider_pending OR (id<>$2 AND state='RUNNING' AND lease_until>clock_timestamp())) LIMIT 1`,
      [picked.document_id, targetId]);
      if (active.rowCount) return null;
    }
  }
  return queryOne<JobRecord>(
    client,
    `WITH candidate AS (
       SELECT id FROM jobs
       WHERE ((state IN ('QUEUED','RETRY') AND (next_attempt_at IS NULL OR next_attempt_at <= clock_timestamp()))
              OR (state='RUNNING' AND lease_until <= clock_timestamp()))
         AND NOT provider_pending
         AND attempt_count < $1
         AND id = $4
       ORDER BY created_at, id
       LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE jobs j SET state='RUNNING', lease_token=$2,
       lease_until=clock_timestamp() + ($3::integer * interval '1 second'),
       attempt_count=j.attempt_count+1, updated_at=clock_timestamp()
     FROM candidate c WHERE j.id=c.id RETURNING j.*`,
    [input.maxAttempts, input.leaseToken, input.leaseSeconds, targetId],
  );
}

export async function completeJob(
  client: PoolClient,
  jobId: string,
  leaseToken: string,
  checkpoint: string,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE jobs SET state='SUCCEEDED', checkpoint=$3, updated_at=now()
     WHERE id=$1 AND lease_token=$2 AND state='RUNNING' AND NOT provider_pending AND lease_until>clock_timestamp()`,
    [jobId, leaseToken, checkpoint],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function failJob(
  client: PoolClient,
  jobId: string,
  leaseToken: string,
  errorCode: string,
  retryable: boolean,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE jobs SET state=CASE WHEN provider_pending THEN 'DEAD' ELSE $3 END,
       last_error_code=CASE WHEN provider_pending THEN 'PROVIDER_OUTCOME_UNCERTAIN' ELSE $4 END, lease_token=NULL, lease_until=NULL,
       next_attempt_at=CASE WHEN $3::text='RETRY' AND NOT provider_pending THEN now() + interval '5 seconds' ELSE NULL END,
       updated_at=now()
     WHERE id=$1 AND lease_token=$2 AND state='RUNNING'`,
    [jobId, leaseToken, retryable ? 'RETRY' : 'DEAD', errorCode],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function requeueJob(client: PoolClient, jobId: string): Promise<boolean> {
  const row = await queryOne<{ state: string; provider_pending: boolean }>(
    client,
    'SELECT state, provider_pending FROM jobs WHERE id=$1 FOR UPDATE',
    [jobId],
  );
  if (!row) return false;
  if (row.provider_pending) {
    throw Object.assign(
      new Error('PROVIDER_OUTCOME_UNCERTAIN_REQUIRES_RECONCILIATION'),
      { code: 'PROVIDER_OUTCOME_UNCERTAIN_REQUIRES_RECONCILIATION' },
    );
  }
  if (row.state !== 'DEAD' && row.state !== 'RETRY') return false;
  const updated = await client.query(
    `UPDATE jobs SET state='RETRY', next_attempt_at=now(), lease_token=NULL,
       lease_until=NULL, published_at=NULL, updated_at=now()
     WHERE id=$1 AND state IN ('DEAD','RETRY') AND NOT provider_pending`,
    [jobId],
  );
  return (updated.rowCount ?? 0) > 0;
}

export async function resolveUncertainProviderJob(
  client: PoolClient,
  jobId: string,
  reason: string,
): Promise<boolean> {
  const trimmed = reason.trim();
  if (trimmed.length === 0 || trimmed.length > 120) {
    throw new Error('RESOLUTION_REASON_REQUIRED');
  }
  const updated = await queryOne<{ application_id: string | null }>(
    client,
    `UPDATE jobs SET provider_pending=false, updated_at=now()
     WHERE id=$1 AND state='DEAD' AND provider_pending
     RETURNING application_id`,
    [jobId],
  );
  if (!updated) return false;
  await client.query(
    `INSERT INTO audit_events (id, application_id, actor_kind, action, object_id, result_code, event_at)
     VALUES ($1,$2,'STAFF','UNCERTAIN_PROVIDER_RESOLVED',$3,$4,now())`,
    [`audit:uncertain:${randomUUID()}`, updated.application_id, jobId, trimmed],
  );
  return true;
}
