import { FinancialGuard } from '../../src/security/financial-guard.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool } from './helpers.js';
import { buildVerificationOcr } from '../../src/runtime/verification.js';
import { syntheticQuote, syntheticPreflight } from '../helpers/financial.js';
let pool: Pool;
let root: string;
let path: string;
const scope = 'https://europe-west2-documentai.googleapis.com/v1/projects/clever-rite-515818-b7/locations/europe-west2/processors/6b43766029d02cb3:process';
beforeAll(async () => {
  pool = await migratedPool(); root = await mkdtemp(join(tmpdir(), 'verification-'));
  path = join(root, 'access-token.txt');
  await writeFile(path, 'synthetic-token\n', { mode: 0o600 });
});
afterAll(async () => { await pool.end(); await rm(root, { recursive: true, force: true }); });
beforeEach(async () => { await pool.query('TRUNCATE financial_reservations,financial_periods,financial_control CASCADE'); });
function config(runId: string) {
  return { credential: { kind: 'short-lived-file' as const, path, expiresAt: Date.now() + 600_000 },
    pool, runId, quotes: [syntheticQuote(scope, 40)], projectId: 'clever-rite-515818-b7',
    location: 'europe-west2', processorId: '6b43766029d02cb3', scanner: syntheticPreflight };
}
it.each([200, 401, 503])('uses exact regional scope, holds admission and never retries status %s', async status => {
  const runId = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  const seen: unknown[] = [];
  const ocr = buildVerificationOcr(config(runId), { fetchImpl: async (url, init) => {
    seen.push([url, new Headers(init?.headers).get('authorization'),
      (await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents]);
    return new Response(JSON.stringify({ document: { text: 'synthetic', pages: [{}] } }), { status });
  } });
  const result = ocr.process(Buffer.from('synthetic'), 'image/png');
  if (status === 200) expect((await result).location).toBe('europe-west2');
  else await expect(result).rejects.toThrow('PROVIDER_ERROR');
  expect(seen).toEqual([[scope, 'Bearer synthetic-token', 40]]);
  expect((await pool.query('SELECT count(*)::int FROM financial_reservations WHERE run_id=$1', [runId])).rows[0].count).toBe(1);
});
it('denies missing approval and expired credentials before transport', async () => {
  let calls = 0;
  const options = { fetchImpl: async () => { calls++; return new Response('{}'); } };
  await expect(buildVerificationOcr(config(randomUUID()), options).process(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('FINANCIAL_RUN_DENIED');
  const c = config(randomUUID()); c.credential.expiresAt = 0;
  await expect(buildVerificationOcr(c, options).process(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('VERIFICATION_TOKEN_UNAVAILABLE');
  expect(calls).toBe(0);
});
it.each(['eu/../europe-west2', 'https://evil.invalid', 'europe-west2?evil'])('rejects endpoint injection %s', location => {
  expect(() => buildVerificationOcr({ ...config(randomUUID()), location })).toThrow('INVALID_VERIFICATION_SCOPE');
});
it('rejects missing authorization ID at construction', () => {
  expect(() => buildVerificationOcr(config(''))).toThrow('FINANCIAL_RUN_REQUIRED');
});

it('rechecks credentials after durable admission and keeps the hold on denial', async () => {
  const runId = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  const original = FinancialGuard.prototype.authorize;
  const spy = vi.spyOn(FinancialGuard.prototype, 'authorize').mockImplementation(async function(this: FinancialGuard, url, bounds) {
    await original.call(this, url, bounds);
    await writeFile(path, 'replacement-synthetic-token');
  });
  let calls = 0;
  try {
    const ocr = buildVerificationOcr(config(runId), { fetchImpl: async () => { calls++; return new Response('{}'); } });
    await expect(ocr.process(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('VERIFICATION_TOKEN_UNAVAILABLE');
    expect(calls).toBe(0);
    expect((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents).toBe(40);
  } finally { spy.mockRestore(); await writeFile(path, 'synthetic-token\n'); }
});
it('does not retry a lost response and does not release its hold', async () => {
  const runId = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  let calls = 0;
  const ocr = buildVerificationOcr(config(runId), { fetchImpl: async () => { calls++; throw new Error('synthetic-lost-response'); } });
  await expect(ocr.process(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('PROVIDER_UNAVAILABLE');
  expect(calls).toBe(1);
  expect((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents).toBe(40);
});
