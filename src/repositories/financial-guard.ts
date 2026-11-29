import type { Pool } from 'pg';
import { withTransaction } from './db.js';

function integer(value: number, min: number, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('FINANCIAL_INVALID_CENTS');
}
function evidence(value: string): void {
  if (!value.trim() || value.length > 1000) throw new Error('FINANCIAL_EVIDENCE_REQUIRED');
}
async function lockControl(client: Parameters<Parameters<typeof withTransaction>[1]>[0]): Promise<void> {
  await client.query('INSERT INTO financial_control(singleton) VALUES(true) ON CONFLICT DO NOTHING');
  const result = await client.query('SELECT frozen FROM financial_control WHERE singleton=true FOR UPDATE');
  if (result.rows[0]?.frozen) throw new Error('FINANCIAL_FROZEN');
}

// A reservation ID authorizes exactly one attempted transmission, never a replay.
// A lost commit response must NOT be followed by sending: the durable hold survives.
export async function reservePaidRequest(pool: Pool, input: { id: string; cents: number; scope: string; evidence: string; quoteSnapshot?: object; quoteValidUntil?: string; limitCents?: number; runId?: string }): Promise<void> {
  integer(input.cents, 1, 500); integer(input.limitCents ?? 500, 0, 500);
  evidence(input.evidence); evidence(input.scope);
  await withTransaction(pool, async client => {
    await lockControl(client);
    if (input.quoteValidUntil && !(await client.query('SELECT $1::timestamptz > clock_timestamp() AS valid', [input.quoteValidUntil])).rows[0]?.valid) throw new Error('FINANCIAL_TRUSTED_QUOTE_REQUIRED');
    if ((await client.query('SELECT id FROM financial_reservations WHERE id=$1', [input.id])).rowCount) throw new Error('FINANCIAL_RESERVATION_EXISTS');
    if (input.runId !== undefined) {
      const run = await client.query(`UPDATE financial_runs SET held_cents=held_cents+$2
        WHERE id=$1 AND spent_cents+held_cents+$2 <= limit_cents RETURNING id`, [input.runId, input.cents]);
      if (!run.rowCount) throw new Error('FINANCIAL_RUN_DENIED');
    }
    const period = (await client.query(`SELECT financial_utc_period(clock_timestamp())::text AS period`)).rows[0].period as string;
    // Old ambiguous holds remain liabilities across billing boundaries.
    const unresolved = await client.query(`SELECT 1 FROM financial_reservations WHERE actual_cents IS NULL
      AND period <> $1::date LIMIT 1`, [period]);
    if (unresolved.rowCount) throw new Error('FINANCIAL_PRIOR_PERIOD_UNRESOLVED');
    await client.query('INSERT INTO financial_periods(period, limit_cents) VALUES($1,$2) ON CONFLICT DO NOTHING', [period, input.limitCents ?? 500]);
    // Configuration can tighten an existing period, never raise its ceiling.
    const admitted = await client.query(`UPDATE financial_periods SET limit_cents=LEAST(limit_cents,$2), held_cents=held_cents+$3
      WHERE period=$1 AND spent_cents+held_cents+$3 <= LEAST(limit_cents,$2) RETURNING period`, [period, input.limitCents ?? 500, input.cents]);
    if (!admitted.rowCount) throw new Error('FINANCIAL_BUDGET_EXHAUSTED');
    await client.query(`INSERT INTO financial_reservations(id,period,scope,quote_evidence,reserved_cents,quote_snapshot,run_id) VALUES($1,$2,$3,$4,$5,$6,$7)`, [input.id, period, input.scope, input.evidence, input.cents, JSON.stringify(input.quoteSnapshot ?? {}), input.runId ?? null]);
  });
}

// Operator-only evidence must establish final EUR cost (zero means proven no charge).
// HTTP status, token usage, successful parsing or elapsed time is NOT such evidence.
export async function reconcilePaidRequest(pool: Pool, input: { id: string; actualCents: number; evidence: string }): Promise<void> {
  integer(input.actualCents, 0); evidence(input.evidence);
  await withTransaction(pool, async client => {
    await client.query('INSERT INTO financial_control(singleton) VALUES(true) ON CONFLICT DO NOTHING');
    await client.query('SELECT singleton FROM financial_control WHERE singleton=true FOR UPDATE');
    const row = (await client.query('SELECT * FROM financial_reservations WHERE id=$1 FOR UPDATE', [input.id])).rows[0];
    if (!row) throw new Error('FINANCIAL_RESERVATION_NOT_FOUND');
    if (row.actual_cents !== null) {
      if (Number(row.actual_cents) !== input.actualCents || row.reconciliation_evidence !== input.evidence) throw new Error('FINANCIAL_RECONCILIATION_CONFLICT');
      return;
    }
    await client.query(`UPDATE financial_reservations SET actual_cents=$2,reconciliation_evidence=$3,reconciled_at=clock_timestamp() WHERE id=$1`, [input.id, input.actualCents, input.evidence]);
    await client.query(`UPDATE financial_periods SET held_cents=held_cents-$2,spent_cents=spent_cents+$3 WHERE period=$1`, [row.period, row.reserved_cents, input.actualCents]);
    if (row.run_id !== null) await client.query(`UPDATE financial_runs SET held_cents=held_cents-$2,spent_cents=spent_cents+$3 WHERE id=$1`, [row.run_id, row.reserved_cents, input.actualCents]);
    if (input.actualCents > row.reserved_cents) await client.query("UPDATE financial_control SET frozen=true,freeze_reason='UNDERQUOTED_CONFIRMED_COST' WHERE singleton=true");
  });
}
