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
  return queryOne<JobRecord>(
    client,
    `WITH candidate AS (
       SELECT id FROM jobs
       WHERE ((state IN ('QUEUED','RETRY') AND (next_attempt_at IS NULL OR next_attempt_at <= now()))
              OR (state='RUNNING' AND lease_until <= now()))
         AND attempt_count < $1
         AND ($4::text IS NULL OR id = $4)
       ORDER BY created_at, id
       LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE jobs j SET state='RUNNING', lease_token=$2,
       lease_until=now() + ($3::integer * interval '1 second'),
       attempt_count=j.attempt_count+1, updated_at=now()
     FROM candidate c WHERE j.id=c.id RETURNING j.*`,
    [input.maxAttempts, input.leaseToken, input.leaseSeconds, input.jobId ?? null],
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
     WHERE id=$1 AND lease_token=$2 AND state='RUNNING'`,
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
    `UPDATE jobs SET state=$3, last_error_code=$4, lease_token=NULL, lease_until=NULL,
       next_attempt_at=CASE WHEN $3::text='RETRY' THEN now() + interval '5 seconds' ELSE NULL END,
       updated_at=now()
     WHERE id=$1 AND lease_token=$2 AND state='RUNNING'`,
    [jobId, leaseToken, retryable ? 'RETRY' : 'DEAD', errorCode],
  );
  return (result.rowCount ?? 0) > 0;
}
