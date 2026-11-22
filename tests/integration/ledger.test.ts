import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { claimJob, completeJob, enqueueJob, failJob } from '../../src/repositories/ledger.js';
import { withTransaction } from '../../src/repositories/db.js';

let pool: Pool;

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });

describe('durable job ledger', () => {
  it('enqueues once per idempotency key', async () => {
    const input = {
      id: randomUUID(), idempotencyKey: 'ingest:msg-1', kind: 'ingest',
    };
    await withTransaction(pool, (c) => enqueueJob(c, input));
    const second = await withTransaction(pool, (c) => enqueueJob(c, { ...input, id: randomUUID() }));
    expect(second).toBe(false);
    const count = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM jobs');
    expect(count.rows[0]?.count).toBe('1');
  });

  it('claims a job once and fences a stale lease', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-1', idempotencyKey: 'extract:doc-1', kind: 'extract',
    }));
    const first = await withTransaction(pool, (c) => claimJob(c, {
      leaseToken: 'lease-A', leaseSeconds: 60, maxAttempts: 5,
    }));
    expect(first?.id).toBe('job-1');
    expect(first?.state).toBe('RUNNING');

    const second = await withTransaction(pool, (c) => claimJob(c, {
      leaseToken: 'lease-B', leaseSeconds: 60, maxAttempts: 5,
    }));
    expect(second).toBeNull();

    expect(await withTransaction(pool, (c) => completeJob(c, 'job-1', 'lease-B', 'x'))).toBe(false);
    expect(await withTransaction(pool, (c) => completeJob(c, 'job-1', 'lease-A', 'done'))).toBe(true);
    const row = await pool.query<{ state: string; checkpoint: string }>(
      'SELECT state, checkpoint FROM jobs WHERE id=$1', ['job-1'],
    );
    expect(row.rows[0]).toEqual({ state: 'SUCCEEDED', checkpoint: 'done' });
  });

  it('reclaims an expired lease and moves exhausted work to DEAD', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-2', idempotencyKey: 'sync:doc-2', kind: 'sync',
    }));
    await pool.query(
      `UPDATE jobs SET state='RUNNING', lease_token='old', attempt_count=1,
         lease_until=now() - interval '1 minute'
       WHERE id='job-2'`,
    );
    const reclaimed = await withTransaction(pool, (c) => claimJob(c, {
      leaseToken: 'new', leaseSeconds: 60, maxAttempts: 5,
    }));
    expect(reclaimed?.lease_token).toBe('new');
    expect(reclaimed?.attempt_count).toBe(2);

    expect(await withTransaction(pool, (c) => failJob(c, 'job-2', 'new', 'BAD_INPUT', false))).toBe(true);
    const row = await pool.query<{ state: string }>('SELECT state FROM jobs WHERE id=$1', ['job-2']);
    expect(row.rows[0]?.state).toBe('DEAD');
  });
});
