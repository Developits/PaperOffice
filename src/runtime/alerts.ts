import { statfs } from 'node:fs/promises';
import type { Pool } from 'pg';

export type AlertSeverity = 'OK' | 'WARN' | 'CRITICAL';

export interface AlertItem {
  readonly name: string;
  readonly severity: AlertSeverity;
  readonly value: number;
  readonly threshold: number;
}

export interface AlertReport {
  readonly status: AlertSeverity;
  readonly evaluatedAtUtc: string;
  readonly alerts: readonly AlertItem[];
}

export interface EvaluateAlertsOptions {
  readonly stagingRoot?: string;
  readonly diskHighWatermark?: number;
  readonly monthlyBudgetCents?: number;
  readonly backlogWarnCount?: number;
  readonly stuckMinutes?: number;
}

function maxSeverity(items: readonly AlertItem[]): AlertSeverity {
  if (items.some((i) => i.severity === 'CRITICAL')) return 'CRITICAL';
  if (items.some((i) => i.severity === 'WARN')) return 'WARN';
  return 'OK';
}

export async function evaluateAlerts(
  pool: Pool,
  options: EvaluateAlertsOptions = {},
): Promise<AlertReport> {
  const stuckMinutes = options.stuckMinutes ?? 15;
  const backlogWarn = options.backlogWarnCount ?? 25;
  const alerts: AlertItem[] = [];

  const counts = await pool.query<{
    dead_jobs: string;
    provider_uncertain: string;
    stuck_running: string;
    backlog_jobs: string;
    stuck_syncs: string;
    unknown_outbox: string;
    open_conflicts: string;
    quarantined_docs: string;
  }>(
    `SELECT
       (SELECT count(*) FROM jobs WHERE state='DEAD') AS dead_jobs,
       (SELECT count(*) FROM jobs WHERE provider_pending) AS provider_uncertain,
       (SELECT count(*) FROM jobs WHERE state='RUNNING' AND lease_until <= now()) AS stuck_running,
       (SELECT count(*) FROM jobs WHERE state IN ('QUEUED','RETRY') AND created_at < now() - ($1::integer * interval '1 minute')) AS backlog_jobs,
       (SELECT count(*) FROM sync_jobs WHERE state NOT IN ('SUCCEEDED','RESTORE_RECONCILED') AND updated_at < now() - ($1::integer * interval '1 minute')) AS stuck_syncs,
       (SELECT count(*) FROM outbox WHERE state='UNKNOWN') AS unknown_outbox,
       (SELECT count(*) FROM sheet_edit_conflicts WHERE state='OPEN') AS open_conflicts,
       (SELECT count(*) FROM documents WHERE state='QUARANTINED') AS quarantined_docs`,
    [stuckMinutes],
  );
  const row = counts.rows[0];
  if (row) {
    const dead = Number(row.dead_jobs);
    alerts.push({ name: 'dead_jobs', severity: dead > 0 ? 'CRITICAL' : 'OK', value: dead, threshold: 1 });
    const uncertain = Number(row.provider_uncertain);
    alerts.push({ name: 'provider_uncertain_jobs', severity: uncertain > 0 ? 'CRITICAL' : 'OK', value: uncertain, threshold: 1 });
    const stuckRun = Number(row.stuck_running);
    alerts.push({ name: 'stuck_running_jobs', severity: stuckRun > 0 ? 'WARN' : 'OK', value: stuckRun, threshold: 1 });
    const backlog = Number(row.backlog_jobs);
    alerts.push({
      name: 'job_backlog',
      severity: backlog >= backlogWarn * 2 ? 'CRITICAL' : backlog >= backlogWarn ? 'WARN' : 'OK',
      value: backlog,
      threshold: backlogWarn,
    });
    const stuckSync = Number(row.stuck_syncs);
    alerts.push({ name: 'stuck_sync_jobs', severity: stuckSync > 0 ? 'WARN' : 'OK', value: stuckSync, threshold: 1 });
    const unknownOutbox = Number(row.unknown_outbox);
    alerts.push({ name: 'unknown_outbox', severity: unknownOutbox > 0 ? 'WARN' : 'OK', value: unknownOutbox, threshold: 1 });
    const conflicts = Number(row.open_conflicts);
    alerts.push({ name: 'open_sheet_conflicts', severity: conflicts > 0 ? 'WARN' : 'OK', value: conflicts, threshold: 1 });
    const quarantined = Number(row.quarantined_docs);
    alerts.push({ name: 'quarantined_documents', severity: quarantined > 0 ? 'WARN' : 'OK', value: quarantined, threshold: 1 });
  }

  if (options.stagingRoot) {
    try {
      const fs = await statfs(options.stagingRoot);
      const total = fs.blocks * fs.bsize;
      const avail = fs.bavail * fs.bsize;
      const usedPct = total > 0 ? Math.round(((total - avail) / total) * 100) : 0;
      const crit = options.diskHighWatermark ?? 80;
      const warn = Math.max(10, crit - 10);
      alerts.push({
        name: 'disk_usage_percent',
        severity: usedPct >= crit ? 'CRITICAL' : usedPct >= warn ? 'WARN' : 'OK',
        value: usedPct,
        threshold: crit,
      });
    } catch {
      alerts.push({ name: 'disk_usage_percent', severity: 'WARN', value: -1, threshold: options.diskHighWatermark ?? 80 });
    }
  }

  const cap = options.monthlyBudgetCents ?? 0;
  if (cap > 0) {
    try {
      const budget = await pool.query<{ used_cents: string }>(
        `SELECT COALESCE(SUM(held_cents + spent_cents), 0) AS used_cents
         FROM financial_runs
         WHERE created_at >= date_trunc('month', now())`,
      );
      const used = Number(budget.rows[0]?.used_cents ?? 0);
      const pct = Math.round((used / cap) * 100);
      alerts.push({
        name: 'monthly_budget_percent',
        severity: pct >= 100 ? 'CRITICAL' : pct >= 80 ? 'WARN' : 'OK',
        value: pct,
        threshold: 100,
      });
    } catch {
      // financial_runs table may not exist in non-billing test schemas
    }
  }

  return {
    status: maxSeverity(alerts),
    evaluatedAtUtc: new Date().toISOString(),
    alerts,
  };
}

export async function sendAlertWebhook(
  webhookUrl: string,
  report: AlertReport,
  options: { readonly fetchImpl?: typeof fetch; readonly timeoutMs?: number } = {},
): Promise<{ readonly delivered: boolean; readonly status: number | null }> {
  const parsed = new URL(webhookUrl);
  const loopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback))
      || parsed.username || parsed.password) {
    throw new Error('ALERT_WEBHOOK_URL_INVALID');
  }
  const safeBody = JSON.stringify({
    status: report.status,
    evaluatedAtUtc: report.evaluatedAtUtc,
    alerts: report.alerts.filter((a) => a.severity !== 'OK'),
  });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const response = await fetchImpl(parsed.toString(), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    headers: { 'content-type': 'application/json' },
    body: safeBody,
  });
  await response.body?.cancel().catch(() => {});
  return { delivered: response.ok, status: response.status };
}
