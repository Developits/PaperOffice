const counters = new Map<string, number>();
const latencies = new Map<string, number[]>();
const errorCodes = new Map<string, number>();
const MAX_LATENCY_SAMPLES = 256;

export interface LatencySummary {
  readonly count: number;
  readonly maxMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
}

export function increment(metric: string, amount = 1): void {
  counters.set(metric, (counters.get(metric) ?? 0) + amount);
}

export function observeLatency(metric: string, durationMs: number): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return;
  const bucket = latencies.get(metric) ?? [];
  bucket.push(Math.round(durationMs));
  if (bucket.length > MAX_LATENCY_SAMPLES) bucket.shift();
  latencies.set(metric, bucket);
}

export function recordErrorCode(scope: string, code: string): void {
  const safeScope = /^[a-z0-9._-]{1,48}$/i.test(scope) ? scope : 'other';
  const safeCode = /^[A-Z0-9_:-]{1,64}$/.test(code) ? code : 'OTHER';
  const key = `${safeScope}:${safeCode}`;
  errorCodes.set(key, (errorCodes.get(key) ?? 0) + 1);
}

export function snapshot(): Record<string, number> {
  return Object.fromEntries([...counters.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

function summarize(samples: readonly number[]): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))] ?? 0;
  return {
    count: sorted.length,
    maxMs: sorted[sorted.length - 1] ?? 0,
    p50Ms: idx(0.5),
    p95Ms: idx(0.95),
  };
}

export function detailedSnapshot(): {
  readonly counters: Record<string, number>;
  readonly latencies: Record<string, LatencySummary>;
  readonly errorCodes: Record<string, number>;
} {
  return {
    counters: snapshot(),
    latencies: Object.fromEntries(
      [...latencies.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, summarize(v)]),
    ),
    errorCodes: Object.fromEntries([...errorCodes.entries()].sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function resetMetrics(): void {
  counters.clear();
  latencies.clear();
  errorCodes.clear();
}
