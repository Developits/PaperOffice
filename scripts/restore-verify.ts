import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/repositories/db.js';
import { loadKeyFile } from '../src/security/keys.js';
import { buildRuntimeProviders } from '../src/runtime/providers.js';
import {
  reconcileRestoredCheckpoint,
  verifyEncryptedBackupBuffer,
} from '../src/runtime/restore-reconcile.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const args = process.argv.slice(2);
const backupPath = args.find((a) => !a.startsWith('--'));
const reconcile = args.includes('--reconcile');
const resumeIfClean = args.includes('--resume-if-clean');

if (!backupPath) {
  console.error('usage: restore-verify <encrypted-backup-path> [--reconcile] [--resume-if-clean]');
  process.exit(1);
}

const key = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const raw = await readFile(backupPath);
const verified = verifyEncryptedBackupBuffer(raw, key);

// Verify current database permanent-receipt consistency before resuming outbound dispatch.
const pool = createPool(config.DATABASE_URL, 2);
try {
  const counts = await pool.query<{
    apps: string; saved_docs: string; sheet_rows: string; unresolved_sync: string;
  }>(
    `SELECT
       (SELECT count(*)::text FROM applications) AS apps,
       (SELECT count(*)::text FROM documents WHERE state='SAVED') AS saved_docs,
       (SELECT count(*)::text FROM sheet_rows) AS sheet_rows,
       (SELECT count(*)::text FROM sync_jobs WHERE state IN ('QUEUED','RUNNING','RETRY','REVIEW')) AS unresolved_sync`,
  );
  let reconcileReport = undefined;
  if (reconcile) {
    const providers = await buildRuntimeProviders(config, pool);
    reconcileReport = await reconcileRestoredCheckpoint({
      pool,
      storage: providers.storage,
      drive: providers.drive,
      sheets: providers.sheets,
      ...(providers.ownerSheets ? { ownerSheets: providers.ownerSheets } : {}),
      fieldKey: key,
      spreadsheetId: config.SHEETS_ID,
      sheetTabId: config.SHEETS_TAB,
      now: new Date().toISOString(),
      resumeIfClean,
    });
  }
  console.log(JSON.stringify({
    backupVerified: true,
    sqlBytes: verified.sqlBytes,
    dbSummary: counts.rows[0],
    ...(reconcileReport ? { reconcileReport } : {}),
  }, null, 2));
} finally {
  await pool.end();
}
