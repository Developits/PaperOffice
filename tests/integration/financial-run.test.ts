// Synthetic PostgreSQL and injected transports only; never provider billing evidence.
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool } from './helpers.js';
import { reservePaidRequest, reconcilePaidRequest } from '../../src/repositories/financial-guard.js';
import { FinancialGuard } from '../../src/security/financial-guard.js';
import { syntheticQuote, syntheticPreflight } from '../helpers/financial.js';
import { DocumentAiRest } from '../../src/adapters/document-ai-rest.js';
import { VertexAiRest } from '../../src/adapters/vertex-ai-rest.js';
import { StaticTokenProvider } from '../../src/adapters/google-auth.js';
let pool: Pool;
beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await pool.query('TRUNCATE financial_reservations, financial_periods, financial_control CASCADE'); });
it.each(['server', 'lost-response'])('retains cumulative holds and denies a later explicit invocation after uncertain delivery: %s', async mode => {
  const runId = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  const base = 'https://synthetic.invalid';
  const ocrScope = `${base}/v1/projects/p/locations/eu/processors/ocr:process`;
  const aiScope = `${base}/v1/projects/p/locations/eu/publishers/google/models/synthetic:generateContent`;
  const guard = new FinancialGuard(pool, [syntheticQuote(ocrScope, 40), syntheticQuote(aiScope, 40)], 500, runId);
  let calls = 0;
  const observed: number[] = [];
  const fetchImpl: typeof fetch = async () => {
    calls++;
    observed.push((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents);
    if (mode === 'lost-response') throw new Error('SYNTHETIC_LOST_RESPONSE');
    return new Response('{}', { status: 503 });
  };
  const ocr = new DocumentAiRest({ baseUrl: base, projectId: 'p', location: 'eu', processorId: 'ocr', tokens: new StaticTokenProvider('synthetic'), financialGuard: guard, preflightScanner: syntheticPreflight }, { fetchImpl, baseDelayMs: 0, retries: 0 });
  await expect(ocr.process(Buffer.from('SYNTHETIC'), 'application/pdf')).rejects.toThrow();
  const ai = new VertexAiRest({ baseUrl: base, projectId: 'p', location: 'eu', modelId: 'synthetic', tokens: new StaticTokenProvider('synthetic'), financialGuard: guard, maxOutputTokens: 100 }, { fetchImpl, baseDelayMs: 0 });
  const extract = () => ai.extract({ fullText: 'SYNTHETIC', pages: [{ pageNumber: 1, text: 'SYNTHETIC', confidence: 1 }], location: 'eu', schemaVersion: 'synthetic', processorVersion: 'synthetic' }, 'PASSPORT');
  await expect(extract()).rejects.toThrow(mode === 'server' ? 'PROVIDER_ERROR' : 'PROVIDER_UNAVAILABLE');
  await expect(extract()).rejects.toThrow('FINANCIAL_RUN_DENIED');
  expect(calls).toBe(2);
  expect(observed).toEqual([40, 80]);
  expect((await pool.query('SELECT count(*)::int FROM financial_reservations WHERE run_id=$1', [runId])).rows[0].count).toBe(2);
});
it('retains spent authorization over month rollover and records full debt with a global freeze', async () => {
  const runId = randomUUID(), id = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  await reservePaidRequest(pool, { id, runId, cents: 80, scope: 'synthetic', evidence: 'SYNTHETIC' });
  await pool.query("INSERT INTO financial_periods(period,limit_cents,held_cents) VALUES('2000-01-01',500,80)");
  await pool.query("UPDATE financial_reservations SET period='2000-01-01' WHERE id=$1", [id]);
  await pool.query("UPDATE financial_periods SET held_cents=0 WHERE period<>'2000-01-01'");
  await expect(reservePaidRequest(pool, { id: randomUUID(), runId, cents: 1, scope: 'synthetic', evidence: 'SYNTHETIC' })).rejects.toThrow('FINANCIAL_PRIOR_PERIOD_UNRESOLVED');
  await reconcilePaidRequest(pool, { id, actualCents: 80, evidence: 'SYNTHETIC_FINAL' });
  await reconcilePaidRequest(pool, { id, actualCents: 80, evidence: 'SYNTHETIC_FINAL' });
  await expect(reservePaidRequest(pool, { id: randomUUID(), runId, cents: 21, scope: 'synthetic', evidence: 'SYNTHETIC' })).rejects.toThrow('FINANCIAL_RUN_DENIED');
  const last = randomUUID();
  await reservePaidRequest(pool, { id: last, runId, cents: 20, scope: 'synthetic', evidence: 'SYNTHETIC' });
  await reconcilePaidRequest(pool, { id: last, actualCents: 200, evidence: 'SYNTHETIC_DEBT' });
  expect((await pool.query('SELECT held_cents::int,spent_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0]).toEqual({ held_cents: 0, spent_cents: 280 });
  await expect(reservePaidRequest(pool, { id: randomUUID(), cents: 1, scope: 'synthetic', evidence: 'SYNTHETIC' })).rejects.toThrow('FINANCIAL_FROZEN');
});
it('denies unknown run IDs, replay and raised or rebound authorization; monthly denial rolls back both ledgers', async () => {
  const runId = randomUUID();
  const attempt = { id: randomUUID(), runId, cents: 20, scope: 'synthetic', evidence: 'SYNTHETIC' };
  await expect(reservePaidRequest(pool, attempt)).rejects.toThrow('FINANCIAL_RUN_DENIED');
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  await expect(pool.query('UPDATE financial_runs SET limit_cents=500 WHERE id=$1', [runId])).rejects.toThrow('FINANCIAL_RUN_AUTHORIZATION_IMMUTABLE');
  await expect(pool.query('UPDATE financial_runs SET id=$2 WHERE id=$1', [runId, randomUUID()])).rejects.toThrow('FINANCIAL_RUN_AUTHORIZATION_IMMUTABLE');
  await expect(reservePaidRequest(pool, { ...attempt, limitCents: 0 })).rejects.toThrow('FINANCIAL_BUDGET_EXHAUSTED');
  expect((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents).toBe(0);
  await reservePaidRequest(pool, attempt);
  await expect(reservePaidRequest(pool, attempt)).rejects.toThrow('FINANCIAL_RESERVATION_EXISTS');
  await reconcilePaidRequest(pool, { id: attempt.id, actualCents: 0, evidence: 'SYNTHETIC_PROVEN_NO_CHARGE' });
  expect((await pool.query('SELECT held_cents::int,spent_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0]).toEqual({ held_cents: 0, spent_cents: 0 });
});
it('serializes independent processes and preserves their holds after exit', async () => {
  const runId = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  const child = () => new Promise<number | null>((resolve, reject) => {
    const p = spawn(process.execPath, ['--v8-pool-size=1', '--import', 'tsx', 'tests/helpers/financial-child.ts'], {
      env: { UV_THREADPOOL_SIZE: '1', GOMAXPROCS: '1', PATH: '/usr/local/bin:/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir(), DATABASE_URL: process.env['DATABASE_URL']!, SYNTHETIC_RUN_ID: runId }, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let error = ''; p.stderr.on('data', b => { error += String(b); });
    p.once('error', reject); p.once('close', code => { if (code === 0 || code === 3) resolve(code); else reject(new Error(error)); });
  });
  expect((await Promise.all([child(), child(), child()])).filter(c => c === 0)).toHaveLength(2);
  expect(await child()).toBe(3);
  expect((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents).toBe(100);
});
it('does not inherit capacity from a different approved run or another monthly configuration', async () => {
  const a = randomUUID(), b = randomUUID();
  for (const runId of [a, b]) await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_SEPARATE_APPROVAL']);
  const reserve = (runId: string, cents: number) => reservePaidRequest(pool, { id: randomUUID(), runId, cents, scope: 'synthetic', evidence: 'SYNTHETIC', limitCents: 500 });
  await Promise.all([reserve(a, 100), reserve(b, 100)]);
  await expect(reserve(a, 1)).rejects.toThrow('FINANCIAL_RUN_DENIED');
  await expect(reserve(b, 1)).rejects.toThrow('FINANCIAL_RUN_DENIED');
  expect((await pool.query('SELECT held_cents::int FROM financial_periods')).rows[0].held_cents).toBe(200);
});
it('denies an unprovisioned run before OCR transport even with a valid synthetic quote', async () => {
  const base = 'https://synthetic.invalid';
  const scope = `${base}/v1/projects/p/locations/eu/processors/ocr:process`;
  const guard = new FinancialGuard(pool, [syntheticQuote(scope)], 500, randomUUID());
  let calls = 0;
  const ocr = new DocumentAiRest({ baseUrl: base, projectId: 'p', location: 'eu', processorId: 'ocr', tokens: new StaticTokenProvider('synthetic'), financialGuard: guard, preflightScanner: syntheticPreflight }, { fetchImpl: async () => { calls++; return new Response('{}'); } });
  await expect(ocr.process(Buffer.from('SYNTHETIC'), 'application/pdf')).rejects.toThrow('FINANCIAL_RUN_DENIED');
  expect(calls).toBe(0);
  expect((await pool.query('SELECT count(*)::int FROM financial_reservations')).rows[0].count).toBe(0);
});
it('preserves a prior 100-cent liability while a smaller 56-cent approval shares a 156-cent monthly ceiling', async () => {
  const oldRun = randomUUID(), newRun = randomUUID();
  await pool.query('ALTER TABLE financial_runs DROP CONSTRAINT financial_runs_limit_cents_check; ALTER TABLE financial_runs ADD CONSTRAINT financial_runs_limit_cents_check CHECK(limit_cents=100)');
  await pool.query('INSERT INTO financial_runs(id,limit_cents,authorization_evidence) VALUES($1,100,$2)', [oldRun, 'SYNTHETIC_OLD_APPROVAL']);
  await reservePaidRequest(pool, { id: randomUUID(), runId: oldRun, cents: 100, scope: 'synthetic', evidence: 'SYNTHETIC', limitCents: 100 });
  const old = (await pool.query('SELECT * FROM financial_runs WHERE id=$1', [oldRun])).rows[0];
  const reservation = (await pool.query('SELECT * FROM financial_reservations WHERE run_id=$1', [oldRun])).rows;
  await pool.query(await readFile('migrations/0009_financial_run_ceilings.sql', 'utf8'));
  // Explicit operator action, never an automatic runtime ceiling increase.
  await pool.query('UPDATE financial_periods SET limit_cents=156 WHERE limit_cents=100 AND held_cents=100');
  await pool.query('INSERT INTO financial_runs(id,limit_cents,authorization_evidence) VALUES($1,56,$2)', [newRun, 'SYNTHETIC_NEW_56_APPROVAL']);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => reservePaidRequest(pool, {
    id: randomUUID(), runId: newRun, cents: 14, scope: 'synthetic', evidence: 'SYNTHETIC', limitCents: 156,
  })));
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(4);
  expect((await pool.query('SELECT held_cents::int,limit_cents FROM financial_periods')).rows[0]).toEqual({ held_cents: 156, limit_cents: 156 });
  expect((await pool.query('SELECT * FROM financial_runs WHERE id=$1', [oldRun])).rows[0]).toEqual(old);
  expect((await pool.query('SELECT * FROM financial_reservations WHERE run_id=$1', [oldRun])).rows).toEqual(reservation);
  await expect(pool.query('UPDATE financial_runs SET limit_cents=100 WHERE id=$1', [newRun])).rejects.toThrow('FINANCIAL_RUN_AUTHORIZATION_IMMUTABLE');
  await expect(pool.query("UPDATE financial_runs SET authorization_evidence='changed' WHERE id=$1", [newRun])).rejects.toThrow('FINANCIAL_RUN_AUTHORIZATION_IMMUTABLE');
  for (const invalid of [0, -1, 101]) await expect(pool.query('INSERT INTO financial_runs(id,limit_cents,authorization_evidence) VALUES($1,$2,$3)', [randomUUID(), invalid, 'SYNTHETIC'])).rejects.toThrow();
});
it('atomically admits at most 100 cents for a durable run independently of monthly capacity', async () => {
  const runId = randomUUID();
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, 'SYNTHETIC_APPROVAL']);
  const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => reservePaidRequest(pool, {
    id: randomUUID(), cents: 30, scope: 'synthetic', evidence: 'SYNTHETIC', runId,
  })));
  expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(3);
  expect((await pool.query('SELECT limit_cents,held_cents::int,spent_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0]).toEqual({ limit_cents: 100, held_cents: 90, spent_cents: 0 });
});
