import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config.js';
import { migratedPool, resetDomainData } from './helpers.js';
import { withTransaction } from '../../src/repositories/db.js';
import { enqueueJob } from '../../src/repositories/ledger.js';
import { startBoss, stopBoss } from '../../src/jobs/boss.js';
import { handleDomainJob, recoverDueJobs } from '../../src/jobs/dispatcher.js';
import type { PgBoss } from 'pg-boss';

let pool: Pool;
let boss: PgBoss;

beforeAll(async () => {
  pool = await migratedPool();
  boss = await startBoss(loadConfig());
});
afterAll(async () => {
  await stopBoss(boss);
  await pool.end();
});
beforeEach(async () => { await resetDomainData(pool); });

describe('pg-boss dispatcher and recovery', () => {
  it('publishes opaque refs once and records the dispatch checkpoint', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-1', idempotencyKey: 'ingest:m1', kind: 'ingest',
    }));
    expect(await recoverDueJobs(pool, boss)).toBe(1);
    expect(await recoverDueJobs(pool, boss)).toBe(0);
    const row = await pool.query<{ published_at: Date | null }>(
      'SELECT published_at FROM jobs WHERE id=$1', ['job-1'],
    );
    expect(row.rows[0]?.published_at).toBeInstanceOf(Date);
    expect(row.rows[0]?.published_at).not.toBeNull();
  });

  it('republishes an unacknowledged dispatch after the recovery window', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-2', idempotencyKey: 'ingest:m2', kind: 'ingest',
    }));
    await recoverDueJobs(pool, boss);
    await pool.query(
      `UPDATE jobs SET published_at=now() - interval '2 minutes' WHERE id='job-2'`,
    );
    expect(await recoverDueJobs(pool, boss, { republishAfterSeconds: 30 })).toBe(1);
  });

  it('fences duplicate deliveries and late results against the ledger', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-3', idempotencyKey: 'extract:d1', kind: 'extract',
    }));
    let calls = 0;
    const processor = async (): Promise<void> => { calls += 1; };
    const ref = { jobId: 'job-3', operation: 'extract' as const };
    expect(await handleDomainJob(pool, ref, processor)).toBe(true);
    expect(await handleDomainJob(pool, ref, processor)).toBe(false);
    expect(calls).toBe(1);
    const row = await pool.query<{ state: string }>("SELECT state FROM jobs WHERE id='job-3'");
    expect(row.rows[0]?.state).toBe('SUCCEEDED');
  });

  it('moves exhausted work to DEAD instead of dropping it silently', async () => {
    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'job-4', idempotencyKey: 'sync:d2', kind: 'sync',
    }));
    const failed = Object.assign(new Error('permanent'), { code: 'BAD_INPUT', retryable: false });
    expect(await handleDomainJob(pool, { jobId: 'job-4', operation: 'sync' }, async () => {
      throw failed;
    })).toBe(false);
    const row = await pool.query<{ state: string }>("SELECT state FROM jobs WHERE id='job-4'");
    expect(row.rows[0]?.state).toBe('DEAD');
  });
});
