import { loadConfig } from '../src/config.js';
import { createPool } from '../src/repositories/db.js';
import { evaluateAlerts, sendAlertWebhook } from '../src/runtime/alerts.js';

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const args = process.argv.slice(2);
const webhookIdx = args.indexOf('--webhook-url');
const webhookUrl = webhookIdx >= 0 ? args[webhookIdx + 1] : undefined;

const config = loadConfig();
const pool = createPool(config.DATABASE_URL, 2);
try {
  const report = await evaluateAlerts(pool, {
    stagingRoot: config.TEMP_STORAGE_ROOT,
    diskHighWatermark: config.DISK_HIGH_WATERMARK,
    monthlyBudgetCents: config.PAID_MONTHLY_EUR_CENTS,
  });
  console.log(JSON.stringify(report, null, 2));
  if (webhookUrl && report.status !== 'OK') {
    await sendAlertWebhook(webhookUrl, report);
  }
  if (report.status === 'CRITICAL') process.exit(1);
} finally {
  await pool.end();
}
