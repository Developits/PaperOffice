// Explicit disposable verification bootstrap, never selected by production startup.
// Uses the ordinary image's real durable dispatcher/processor, not inline ingestion.
import { readFile } from 'node:fs/promises';
import { loadConfig } from '/app/dist/config.js';
import { createPool } from '/app/dist/repositories/db.js';
import { startBoss, stopBoss } from '/app/dist/jobs/boss.js';
import { registerDomainWorker } from '/app/dist/jobs/dispatcher.js';
import { createDomainJobProcessor } from '/app/dist/jobs/processor.js';
import { OpenWaDeveloperMediaProvider } from '/app/dist/adapters/openwa-developer-media.js';
import { IsolatedScanner } from '/app/dist/security/isolated-scanner.js';
import { EncryptedFilesystemStorage } from '/app/dist/adapters/storage.encrypted.js';
import { disabledOcr, disabledAi, disabledDrive, disabledSheets } from '/app/dist/runtime/disabled.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 5);
const key = await readFile('/synthetic/key');
const boss = await startBoss(config);
const providers = {
  media: new OpenWaDeveloperMediaProvider({ baseUrl: 'http://127.0.0.1:18991', apiKey: 'synthetic-only', sessionId: 'synthetic', allowedChatIds: ['12345678900@c.us'] }),
  scanner: new IsolatedScanner({ socketPath: config.SCANNER_SOCKET_PATH, maxBytes: config.MAX_FILE_BYTES, maxPages: config.MAX_PAGES }),
  storage: new EncryptedFilesystemStorage('/staging'),
  ocr: disabledOcr, ai: disabledAi, drive: disabledDrive, sheets: disabledSheets,
  whatsapp: { send: async () => { throw new Error('VERIFICATION_SEND_DENIED'); } },
};
const processor = createDomainJobProcessor({
  pool, providers, liveMessagingOnly: false, livePilotWaAllowlist: '12345678900', sensitiveMediaEnabled: true,
  storageKey: key, fieldKey: key, tokenKey: key,
  tempStorageRoot: '/staging', maxFileBytes: config.MAX_FILE_BYTES, maxPages: config.MAX_PAGES,
  stagingQuotas: { globalBytes: config.STAGING_GLOBAL_BYTES, globalFiles: config.STAGING_GLOBAL_FILES, contactBytes: config.STAGING_CONTACT_BYTES, contactFiles: config.STAGING_CONTACT_FILES, minFreeBytes: config.STAGING_MIN_FREE_BYTES },
  diskHighWatermark: config.DISK_HIGH_WATERMARK, tempRetentionDays: config.TEMP_RETENTION_DAYS,
  batchQuietSeconds: config.BATCH_QUIET_SECONDS, reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
  serviceWindowHours: config.SERVICE_WINDOW_HOURS, approvedTemplates: [], spreadsheetId: '', sheetTabId: '',
});
await registerDomainWorker(boss, pool, processor);
console.log('worker ready (explicit offline OpenWA developer bootstrap)');
const shutdown = async () => { await stopBoss(boss); await pool.end(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
