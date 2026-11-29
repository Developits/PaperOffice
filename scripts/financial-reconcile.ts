// SSH/operator-only tool. Never expose as HTTP or call from automatic retention.
import { z } from 'zod';
import { createPool } from '../src/repositories/db.js';
import { reconcilePaidRequest } from '../src/repositories/financial-guard.js';
const args = process.argv.slice(2);
if (args.length !== 6 || args[0] !== '--reservation' || args[2] !== '--confirmed-eur-cents' || args[4] !== '--evidence') {
  throw new Error('Usage: tsx scripts/financial-reconcile.ts --reservation UUID --confirmed-eur-cents INTEGER --evidence OPAQUE_EVIDENCE_REF');
}
const id = z.uuid().parse(args[1]);
const cents = z.string().regex(/^(0|[1-9][0-9]*)$/).transform(Number).pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).parse(args[3]);
const evidence = z.string().trim().min(1).max(1000).parse(args[5]);
const pool = createPool(z.string().min(1).parse(process.env['DATABASE_URL']), 1);
try {
  await reconcilePaidRequest(pool, { id, actualCents: cents, evidence });
  const row = (await pool.query('SELECT actual_cents,reconciliation_evidence FROM financial_reservations WHERE id=$1', [id])).rows[0];
  if (Number(row?.actual_cents) !== cents || row?.reconciliation_evidence !== evidence) throw new Error('FINANCIAL_READBACK_FAILED');
  console.log('Financial reconciliation verified. No provider call was made.');
} finally { await pool.end(); }
