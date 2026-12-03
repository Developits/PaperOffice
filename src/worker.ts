import { loadConfig, parseCsv } from './config.js';
import { startBoss, stopBoss } from './jobs/boss.js';
import { registerDomainWorker } from './jobs/dispatcher.js';
import { createDomainJobProcessor } from './jobs/processor.js';
import { createPool } from './repositories/db.js';
import { ensureDefaultOwners } from './repositories/records.js';
import { loadKeyFile } from './security/keys.js';
import { buildRuntimeProviders } from './runtime/providers.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 5);
const storageKey = await loadKeyFile(config.TEMP_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const fieldKey = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);

await ensureDefaultOwners(pool, {
  mukter: config.DRIVE_ROOT_MUKTER,
  own: config.DRIVE_ROOT_OWN,
});

const providers = await buildRuntimeProviders(config, pool, storageKey);
const boss = await startBoss(config);

const processor = createDomainJobProcessor({
  liveMessagingOnly: config.LIVE_MESSAGING_ONLY,
  scanConcurrency: config.SCAN_CONCURRENCY,
  ocrConcurrency: config.OCR_GLOBAL_CONCURRENCY,
  pool,
  livePilotWaAllowlist: config.LIVE_PILOT_WA_ALLOWLIST,
  sensitiveMediaEnabled: config.DIRECT_SENSITIVE_MEDIA_ENABLED,
  providers,
  storageKey,
  fieldKey,
  tokenKey: fieldKey,
  tempStorageRoot: config.TEMP_STORAGE_ROOT,
  maxFileBytes: config.MAX_FILE_BYTES,
  stagingQuotas: { globalBytes: config.STAGING_GLOBAL_BYTES, globalFiles: config.STAGING_GLOBAL_FILES,
    contactBytes: config.STAGING_CONTACT_BYTES, contactFiles: config.STAGING_CONTACT_FILES, minFreeBytes: config.STAGING_MIN_FREE_BYTES },
  maxPages: config.MAX_PAGES,
  diskHighWatermark: config.DISK_HIGH_WATERMARK,
  tempRetentionDays: config.TEMP_RETENTION_DAYS,
  batchQuietSeconds: config.BATCH_QUIET_SECONDS,
  reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
  serviceWindowHours: config.SERVICE_WINDOW_HOURS,
  approvedTemplates: parseCsv(config.APPROVED_TEMPLATES),
  spreadsheetId: config.SHEETS_ID,
  sheetTabId: config.SHEETS_TAB,
  portalBaseUrl: config.PORTAL_BASE_URL,
  uploadTokenTtlDays: config.UPLOAD_TOKEN_TTL_DAYS,
});

await registerDomainWorker(boss, pool, processor, {
  localConcurrency: Math.max(1, Math.min(config.OCR_GLOBAL_CONCURRENCY, 3)),
});

const heartbeat = setInterval(() => {
  console.log(`worker heartbeat (mode=${config.PROVIDER_MODE}, scanner=${config.SCANNER_MODE})`);
}, 60_000);
heartbeat.unref();

console.log(`worker ready (pg-boss schema=${config.PG_BOSS_SCHEMA}, mode=${config.PROVIDER_MODE}, scanner=${config.SCANNER_MODE})`);

const shutdown = async (): Promise<void> => {
  clearInterval(heartbeat);
  await stopBoss(boss);
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
