import { createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/repositories/db.js';
import { loadKeyFile } from '../src/security/keys.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const [backupPath] = process.argv.slice(2);
if (!backupPath) {
  console.error('usage: restore-verify <encrypted-backup-path>');
  process.exit(1);
}

const key = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const raw = await readFile(backupPath);
if (raw.subarray(0, 5).toString('ascii') !== 'POBK1') {
  throw new Error('INVALID_BACKUP_HEADER');
}
const iv = raw.subarray(5, 17);
const tag = raw.subarray(17, 33);
const ciphertext = raw.subarray(33);
const decipher = createDecipheriv('aes-256-gcm', key, iv);
decipher.setAuthTag(tag);
const sql = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
if (!sql.includes('CREATE TABLE') && !sql.includes('PostgreSQL database dump')) {
  throw new Error('BACKUP_SQL_VERIFICATION_FAILED');
}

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
  console.log(JSON.stringify({
    backupVerified: true,
    sqlBytes: sql.length,
    dbSummary: counts.rows[0],
  }, null, 2));
} finally {
  await pool.end();
}
