import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { migratedPool, resetDomainData } from './helpers.js';
import { withTransaction } from '../../src/repositories/db.js';
import { enqueueJob } from '../../src/repositories/ledger.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';
import { evaluateAlerts, sendAlertWebhook } from '../../src/runtime/alerts.js';
import { detailedSnapshot, resetMetrics } from '../../src/security/metrics.js';

let pool: Pool;

beforeAll(async () => {
  pool = await migratedPool();
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await resetDomainData(pool);
  resetMetrics();
});

describe('P6.5 observability, alerts, and metrics', () => {
  it('enforces admin auth on /alerts and /metrics/detailed and returns 503 on CRITICAL dead_jobs', async () => {
    const config = loadConfig({
      ...process.env,
      ADMIN_OPERATIONS_TOKEN: 'obs-admin-token-123',
      TEMP_STORAGE_ROOT: '/tmp',
    });
    const app = createApp({
      config,
      pool,
      waHmacKey: Buffer.alloc(32, 1),
      fieldKey: Buffer.alloc(32, 2),
      adminAllowlist: [],
    });

    expect((await app.request('/alerts')).status).toBe(403);
    expect((await app.request('/metrics/detailed')).status).toBe(403);

    const okRes = await app.request('/alerts', { headers: { 'x-admin-token': 'obs-admin-token-123' } });
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json() as { status: string };
    expect(['OK', 'WARN']).toContain(okBody.status);

    await withTransaction(pool, (c) => enqueueJob(c, {
      id: 'obs-dead-1',
      idempotencyKey: 'obs:dead:1',
      kind: 'sync',
    }));
    await handleDomainJob(pool, { jobId: 'obs-dead-1', operation: 'sync' }, async () => {
      throw Object.assign(new Error('PERMANENT_FAIL'), { code: 'BAD_SYNC_INPUT', retryable: false });
    });

    const critRes = await app.request('/alerts', { headers: { 'x-admin-token': 'obs-admin-token-123' } });
    expect(critRes.status).toBe(503);
    const critBody = await critRes.json() as { status: string; alerts: Array<{ name: string; severity: string }> };
    expect(critBody.status).toBe('CRITICAL');
    expect(critBody.alerts.find((a) => a.name === 'dead_jobs')?.severity).toBe('CRITICAL');

    const metricsRes = await app.request('/metrics/detailed', { headers: { 'x-admin-token': 'obs-admin-token-123' } });
    expect(metricsRes.status).toBe(200);
    const metricsBody = await metricsRes.json() as ReturnType<typeof detailedSnapshot>;
    expect(metricsBody.errorCodes['job.sync:BAD_SYNC_INPUT']).toBe(1);
    expect(metricsBody.latencies['job.sync.ms']?.count).toBe(1);
  });

  it('delivers zero-PII alert summary to a loopback webhook', async () => {
    let receivedBody = '';
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        receivedBody = Buffer.concat(chunks).toString('utf8');
        res.writeHead(204);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('BAD_ADDR');
      const report = await evaluateAlerts(pool, { stagingRoot: '/tmp' });
      const res = await sendAlertWebhook(`http://127.0.0.1:${addr.port}/hook`, {
        ...report,
        status: 'CRITICAL',
        alerts: [{ name: 'dead_jobs', severity: 'CRITICAL', value: 1, threshold: 1 }],
      });
      expect(res).toEqual({ delivered: true, status: 204 });
      expect(JSON.parse(receivedBody)).toMatchObject({
        status: 'CRITICAL',
        alerts: [{ name: 'dead_jobs', severity: 'CRITICAL', value: 1, threshold: 1 }],
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
