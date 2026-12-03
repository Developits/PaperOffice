import { serve } from '@hono/node-server';
import { loadConfig, parseCsv } from './config.js';
import { createPool } from './repositories/db.js';
import { ensureDefaultOwners } from './repositories/records.js';
import { loadKeyFile } from './security/keys.js';
import { EncryptedFilesystemStorage } from './adapters/storage.encrypted.js';
import { PortalEventBus } from './runtime/portal-events.js';
import { createApp } from './app.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 10);
const waHmacKey = await loadKeyFile(config.PASSPORT_HMAC_KEY_FILE, config.ENVIRONMENT);
const fieldKey = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const storageKey = await loadKeyFile(config.TEMP_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const adminAllowlist = parseCsv(config.ADMIN_WA_ALLOWLIST);
const storage = new EncryptedFilesystemStorage(config.TEMP_STORAGE_ROOT);
const eventBus = new PortalEventBus();
await eventBus.start(pool);

await ensureDefaultOwners(pool, {
  mukter: config.DRIVE_ROOT_MUKTER,
  own: config.DRIVE_ROOT_OWN,
});

const app = createApp({
  config,
  pool,
  waHmacKey,
  fieldKey,
  storageKey,
  storage,
  eventBus,
  adminAllowlist,
});

const server = serve({ fetch: app.fetch, hostname: config.API_BIND_HOST, port: config.PORT }, (info) => {
  console.log(
    `PaperOffice listening on http://localhost:${info.port} `
    + `(environment=${config.ENVIRONMENT}, mode=${config.PROVIDER_MODE}, whatsapp=meta, portal=${config.PORTAL_BASE_URL})`,
  );
});

const shutdown = async (): Promise<void> => {
  server.close();
  await eventBus.stop();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
