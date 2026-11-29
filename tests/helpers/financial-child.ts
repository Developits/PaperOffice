// Synthetic disposable-DB child; never load .env or provider credentials.
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/repositories/db.js';
import { reservePaidRequest } from '../../src/repositories/financial-guard.js';
const pool = createPool(process.env['DATABASE_URL']!, 1);
try {
  const id = randomUUID();
  const runId = process.env['SYNTHETIC_RUN_ID'];
  await reservePaidRequest(pool, { id, cents: runId ? 50 : 300, scope: 'synthetic-process', evidence: 'SYNTHETIC_ONLY', ...(runId ? { runId } : {}) });
  process.stdout.write(id);
} catch (error) {
  if (!['FINANCIAL_BUDGET_EXHAUSTED', 'FINANCIAL_RUN_DENIED'].includes((error as Error).message)) throw error;
  process.exitCode = 3;
} finally { await pool.end(); }
