import { serve } from '@hono/node-server';
import { loadConfig, parseCsv } from './config.js';
import { createPool } from './repositories/db.js';
import { ensureDefaultOwners } from './repositories/records.js';
import { loadKeyFile } from './security/keys.js';
import { createApp } from './app.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 5);
const waHmacKey = await loadKeyFile(config.PASSPORT_HMAC_KEY_FILE, config.ENVIRONMENT);
const fieldKey = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const adminAllowlist = parseCsv(config.ADMIN_WA_ALLOWLIST);

await ensureDefaultOwners(pool, {
  mukter: config.DRIVE_ROOT_MUKTER,
  own: config.DRIVE_ROOT_OWN,
});

const app = createApp({
  config,
  pool,
  waHmacKey,
  fieldKey,
  adminAllowlist,
});

const server = serve({ fetch: app.fetch, hostname: config.API_BIND_HOST, port: config.PORT }, (info) => {
  console.log(
    `PaperOffice listening on http://localhost:${info.port} `
    + `(environment=${config.ENVIRONMENT}, mode=${config.PROVIDER_MODE}, whatsapp=${config.WHATSAPP_PROVIDER})`,
  );
});

const shutdown = async (): Promise<void> => {
  server.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
