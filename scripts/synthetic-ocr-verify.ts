import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { OCR_VERIFICATION_RUN_ID, runSyntheticOcrVerification } from '../src/runtime/synthetic-ocr-verification.js';

// No .env, arbitrary DB URL, automatic provisioning, key creation or token-file mode.
const mode = process.argv[2] ?? '--status';
if (process.argv.length > 3 || !['--status', '--execute'].includes(mode)) {
  console.error('USAGE: synthetic-ocr-verify.ts [--status|--execute]'); process.exit(2);
}
const pool = new pg.Pool({ host: '/ledger-socket', port: 5432, database: 'ocr_verification', user: 'verification', max: 1, connectionTimeoutMillis: 5000 });
try {
  if (mode === '--status') {
    const authorization = (await pool.query('SELECT id,limit_cents,spent_cents,held_cents FROM financial_runs WHERE id=$1', [OCR_VERIFICATION_RUN_ID])).rows[0] ?? null;
    const reservations = (await pool.query('SELECT id,created_at,reserved_cents,actual_cents,reconciled_at FROM financial_reservations WHERE run_id=$1 ORDER BY created_at,id', [OCR_VERIFICATION_RUN_ID])).rows;
    console.log(JSON.stringify({ authorization, reservations, invoiceConfirmed: false }, null, 2));
  } else {
    const raw = await readFile('/run/verification/quote.json', 'utf8');
    if (Buffer.byteLength(raw) > 16384) throw new Error('QUOTE_TOO_LARGE');
    const receipt = await runSyntheticOcrVerification({ pool, keyPath: '/run/secrets/google/service-account.json', quotes: JSON.parse(raw) });
    console.log(JSON.stringify(receipt, null, 2));
    if (receipt.outcome !== 'OCR_SUCCEEDED') process.exitCode = 1;
  }
} catch {
  console.error('VERIFICATION_READINESS_DENIED'); process.exitCode = 1;
} finally { await pool.end(); }
