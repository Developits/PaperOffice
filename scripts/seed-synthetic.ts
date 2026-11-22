import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/repositories/db.js';
import { EncryptedFilesystemStorage } from '../src/adapters/storage.encrypted.js';
import { MockDrive, MockExtraction, MockSheets, MockWhatsapp } from '../src/adapters/providers.mock.js';
import { seedSynthetic, type SimulationContext } from '../src/jobs/simulation.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
if (config.ENVIRONMENT === 'production') throw new Error('SYNTHETIC_SEED_FORBIDDEN_IN_PRODUCTION');

const pool = createPool(config.DATABASE_URL, 2);
const ctx: SimulationContext = {
  pool,
  storage: new EncryptedFilesystemStorage(await mkdtemp(join(tmpdir(), 'paperoffice-seed-'))),
  storageKey: randomBytes(32),
  fieldKey: randomBytes(32),
  whatsapp: new MockWhatsapp(),
  drive: new MockDrive(),
  sheets: new MockSheets(),
  extraction: new MockExtraction(),
};
try {
  const seeded = await seedSynthetic(ctx);
  console.log(`seeded synthetic case: ${seeded.applicationId} (no real identifiers)`);
} finally {
  await pool.end();
}
