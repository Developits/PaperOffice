// Disposable offline harness only. Independent process, pool and dispatcher.
import pg from 'pg';
import { handleDomainJob, recoverDueJobs } from '../../src/jobs/dispatcher.js';
import type { PgBoss } from 'pg-boss';
const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 2 });
try {
  let publications = 0;
  await recoverDueJobs(pool, { send: async () => { publications++; } } as unknown as PgBoss);
  const claimed = await handleDomainJob(pool, { jobId: 'ownership', operation: 'extract' }, async () => {});
  process.stdout.write(JSON.stringify({ claimed, publications }));
} finally {
  await pool.end();
}
