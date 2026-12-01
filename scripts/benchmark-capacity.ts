import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Pool } from 'pg';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { EncryptedFilesystemStorage } from '../src/adapters/storage.encrypted.js';

function syntheticPdfBytes(pages: number): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ')}] >>`,
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> >>'),
  ];
  let text = '%PDF-1.7\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(text.length);
    text += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
    + offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  return Buffer.from(`${text}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'utf8');
}

function percentile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))] ?? 0;
}

const config = loadConfig({
  ...process.env,
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://synthetic:synthetic@127.0.0.1:5432/synthetic',
  WHATSAPP_PROVIDER: 'openwa',
  OPENWA_SESSION_ID: 'bench-session',
  OPENWA_WEBHOOK_SECRET: 'bench-webhook-secret',
});

const stubPool = {
  query: async () => ({ rows: [], rowCount: 0 }),
} as unknown as Pool;

const app = createApp({
  config,
  pool: stubPool,
  waHmacKey: randomBytes(32),
  fieldKey: randomBytes(32),
  adminAllowlist: [],
});

const loopMonitor = monitorEventLoopDelay({ resolution: 10 });
loopMonitor.enable();
const cpuBefore = process.cpuUsage();

// 1. Webhook ACK latency benchmark (30 concurrent signed requests)
const webhookLatencies: number[] = [];
await Promise.all(Array.from({ length: 30 }, async (_, idx) => {
  const body = JSON.stringify({ event: 'test', sessionId: 'bench-session', seq: idx });
  const sig = `sha256=${createHmac('sha256', 'bench-webhook-secret').update(body).digest('hex')}`;
  const t0 = performance.now();
  const res = await app.request('/webhooks/openwa', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-openwa-signature': sig },
    body,
  });
  webhookLatencies.push(performance.now() - t0);
  if (res.status !== 200) throw new Error(`WEBHOOK_BENCH_STATUS_${res.status}`);
}));

// 2. Encrypted staging throughput across 1-page and 15-page synthetic PDFs
const stagingDir = await mkdtemp(join(tmpdir(), 'po-cap-bench-'));
const storageLatencies: number[] = [];
try {
  const storageKey = randomBytes(32);
  const storage = new EncryptedFilesystemStorage(stagingDir);
  for (const pages of [1, 5, 15]) {
    const pdf = syntheticPdfBytes(pages);
    const t0 = performance.now();
    const key = `drafts/bench/doc-${pages}/1/original.pdf`;
    await storage.put(key, pdf, storageKey);
    const roundtrip = await storage.read(key, storageKey);
    storageLatencies.push(performance.now() - t0);
    if (!roundtrip.equals(pdf)) throw new Error('STAGING_ROUNDTRIP_MISMATCH');
  }
} finally {
  await rm(stagingDir, { recursive: true, force: true });
}

const cpuDelta = process.cpuUsage(cpuBefore);
loopMonitor.disable();

const webhookP95Ms = Number(percentile(webhookLatencies, 0.95).toFixed(2));
const report = {
  webhookRequests: webhookLatencies.length,
  webhookP50Ms: Number(percentile(webhookLatencies, 0.5).toFixed(2)),
  webhookP95Ms,
  ac10WebhookTargetMs: 2000,
  ac10Passed: webhookP95Ms < 2000,
  stagingRoundtripMaxMs: Number(Math.max(...storageLatencies).toFixed(2)),
  eventLoopP95Ms: Number((loopMonitor.percentile(95) / 1e6).toFixed(2)),
  peakRssMiB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
  cpuUserMs: Number((cpuDelta.user / 1000).toFixed(2)),
};

console.log(JSON.stringify(report, null, 2));
if (!report.ac10Passed) process.exit(1);
