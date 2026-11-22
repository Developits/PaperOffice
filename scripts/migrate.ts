import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/repositories/db.js';
import { applyMigrations, migrationVersions } from '../src/repositories/migrations.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
try {
  const applied = await applyMigrations(pool, path.resolve('migrations'));
  console.log(`applied: ${applied.length === 0 ? 'none (already current)' : applied.join(', ')}`);
  console.log(`versions: ${(await migrationVersions(pool)).join(', ')}`);
} finally {
  await pool.end();
}
