import { loadConfig, parseCsv } from './config.js';
import { startBoss, stopBoss } from './jobs/boss.js';
import { recoverDueJobs } from './jobs/dispatcher.js';
import { createPool } from './repositories/db.js';
import { redactError } from './security/redaction.js';
import { loadKeyFile } from './security/keys.js';
import { buildRuntimeProviders } from './runtime/providers.js';
import { dispatchOutbox, recoverStaleSendingOutbox } from './jobs/outbox.js';
import { runBatchAndDeferralSweep } from './jobs/batch.js';
import { runReminderSweep } from './jobs/reminders.js';
import { runRetentionSweep } from './jobs/retention.js';
import { reconcileStaging } from './repositories/staging-quota.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const boss = await startBoss(config);
const pool = createPool(config.DATABASE_URL, 3);
const fieldKey = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const storageKey = await loadKeyFile(config.TEMP_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const providers = await buildRuntimeProviders(config, pool, storageKey);
const approvedTemplates = parseCsv(config.APPROVED_TEMPLATES);

// Triggers are in-memory; every checkpoint, slot and due time is durable in PostgreSQL.
const timers: NodeJS.Timeout[] = [];
function every(ms: number, name: string, work: () => Promise<unknown>): void {
  let inFlight = false;
  const timer = setInterval(() => {
    if (inFlight) return;
    inFlight = true;
    void work()
      .catch((error) => console.error(`${name} failed: ${redactError(error)}`))
      .finally(() => { inFlight = false; });
  }, ms);
  timer.unref();
  timers.push(timer);
}

every(5_000, 'recovery', async () => {
  await recoverStaleSendingOutbox(pool);
  await recoverDueJobs(pool, boss);
});

every(5_000, 'outbox', () => dispatchOutbox(pool, providers.whatsapp, {
  livePilotWaAllowlist: config.LIVE_PILOT_WA_ALLOWLIST,
  fieldKey,
  approvedTemplates,
  serviceWindowHours: config.SERVICE_WINDOW_HOURS,
  now: new Date(),
}));

every(10_000, 'batch-and-defer', () => runBatchAndDeferralSweep(pool, {
  fieldKey,
  tokenKey: fieldKey,
  now: new Date(),
  batchQuietSeconds: config.BATCH_QUIET_SECONDS,
  reviewDeferSeconds: config.REVIEW_DEFER_SECONDS,
}));

every(60_000, 'reminders', () => runReminderSweep(pool, {
  fieldKey,
  now: new Date(),
  intervalHours: config.REMINDER_INTERVAL_HOURS,
  approvedTemplates,
}));

every(60_000, 'staging-quota', () => reconcileStaging(pool, providers.storage));

every(300_000, 'retention', () => runRetentionSweep(pool, providers.storage, {
  now: new Date(),
  tempRetentionDays: config.TEMP_RETENTION_DAYS,
  postSyncRetentionHours: config.POST_SYNC_TEMP_RETENTION_HOURS,
  orphanBufferDays: 14,
  tokenKey: fieldKey,
  fieldKey,
}));

console.log(`scheduler ready (pg-boss schema=${config.PG_BOSS_SCHEMA}, mode=${config.PROVIDER_MODE})`);

const shutdown = async (): Promise<void> => {
  for (const timer of timers) clearInterval(timer);
  await stopBoss(boss);
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
