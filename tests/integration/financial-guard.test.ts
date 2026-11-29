// Synthetic financial fixtures only; no provider billing acceptance.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { FinancialGuard } from '../../src/security/financial-guard.js';
import { syntheticGuard, syntheticQuote, syntheticPreflight } from '../helpers/financial.js';
import { DocumentAiRest } from '../../src/adapters/document-ai-rest.js';
import { VertexAiRest } from '../../src/adapters/vertex-ai-rest.js';
import { StaticTokenProvider } from '../../src/adapters/google-auth.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { Pool } from 'pg';
import { migratedPool, databaseUrl } from './helpers.js';
import { reservePaidRequest, reconcilePaidRequest } from '../../src/repositories/financial-guard.js';
let pool: Pool;
beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await pool.query('TRUNCATE financial_reservations, financial_periods, financial_control'); });
it('exercises operator reconciliation CLI twice with exact readback and no float acceptance', async () => {
  const id = randomUUID();
  await reservePaidRequest(pool, { id, cents: 100, scope: 'synthetic-cli', evidence: 'SYNTHETIC_ONLY' });
  const env = { UV_THREADPOOL_SIZE: '1', GOMAXPROCS: '1', PATH: '/usr/local/bin:/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir(), DATABASE_URL: process.env['DATABASE_URL']! };
  const args = ['--v8-pool-size=1', '--import', 'tsx', 'scripts/financial-reconcile.ts', '--reservation', id, '--confirmed-eur-cents', '40', '--evidence', 'SYNTHETIC_CONFIRMED_EUR'];
  const run = promisify(execFile);
  await run(process.execPath, args, { env, timeout: 10000 });
  await run(process.execPath, args, { env, timeout: 10000 });
  expect((await pool.query('SELECT actual_cents::int AS actual FROM financial_reservations WHERE id=$1', [id])).rows[0].actual).toBe(40);
  await expect(run(process.execPath, args.map(a => a === '40' ? '0.4' : a), { env, timeout: 10000 })).rejects.toThrow();
});
it('is fail-closed under independent SERIALIZABLE transactions', async () => {
  const isolated = new Pool({ connectionString: databaseUrl, max: 3, options: '-c default_transaction_isolation=serializable' });
  try {
    const results = await Promise.allSettled(Array.from({ length: 3 }, () => reservePaidRequest(isolated, { id: randomUUID(), cents: 300, scope: 'synthetic-isolation', evidence: 'SYNTHETIC_ONLY' })));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect((await pool.query('SELECT sum(held_cents)::int AS held FROM financial_periods')).rows[0].held).toBe(300);
  } finally { await isolated.end(); }
});
it('freezes further authorization when a provider response disproves the page upper bound', async () => {
  const request = ocr(syntheticGuard(pool, [ocrScope], 100), async () => new Response(JSON.stringify({ document: { pages: Array.from({ length: 16 }, () => ({})) } })));
  await expect(request.process(Buffer.from('synthetic'), 'application/pdf')).rejects.toThrow('DOCUMENT_TOO_MANY_PAGES_FOR_ONLINE_OCR');
  await expect(reservePaidRequest(pool, { id: randomUUID(), cents: 1, scope: 'synthetic', evidence: 'synthetic' })).rejects.toThrow('FINANCIAL_FROZEN');
});
it('freezes further authorization when Vertex reports usage beyond the approved token bound', async () => {
  const ai = new VertexAiRest({ baseUrl: base, projectId: 'p', location: 'eu', modelId: 'synthetic', tokens: new StaticTokenProvider('synthetic'), financialGuard: syntheticGuard(pool, [aiScope], 100), maxOutputTokens: 100 }, {
    fetchImpl: async () => new Response(JSON.stringify({ usageMetadata: { promptTokenCount: 100001, candidatesTokenCount: 101 } })) });
  await expect(ai.extract(syntheticOcr, 'PASSPORT')).rejects.toThrow('FINANCIAL_PROVIDER_BOUND_EXCEEDED');
  await expect(reservePaidRequest(pool, { id: randomUUID(), cents: 1, scope: 'synthetic', evidence: 'synthetic' })).rejects.toThrow('FINANCIAL_FROZEN');
});
it('denies unavailable database authorization without transport access', async () => {
  const closed = new Pool({ connectionString: databaseUrl }); await closed.end();
  let calls = 0;
  await expect(ocr(syntheticGuard(closed, [ocrScope]), async () => { calls++; return new Response('{}'); }).process(Buffer.from('synthetic'), 'application/pdf')).rejects.toThrow();
  expect(calls).toBe(0);
});
it.each([0, -1, 1.1, 501, NaN, Infinity])('rejects invalid integer reservation %s without ledger writes', async cents => {
  await expect(reservePaidRequest(pool, { id: randomUUID(), cents, scope: 'synthetic', evidence: 'synthetic' })).rejects.toThrow('FINANCIAL_INVALID_CENTS');
});
it.each([200, 400, 401, 403])('never releases a held charge merely because HTTP returns %s', async status => {
  let calls = 0;
  await expect(ocr(syntheticGuard(pool, [ocrScope], 500), async () => { calls++; return new Response('{}', { status }); }).process(Buffer.from('synthetic'), 'application/pdf')).rejects.toThrow();
  expect(calls).toBe(1);
  expect((await pool.query('SELECT held_cents::int AS held FROM financial_periods')).rows[0].held).toBe(500);
});
it('rechecks quote expiry after waiting for the database admission lock', async () => {
  const c = await pool.connect();
  await c.query('INSERT INTO financial_control(singleton) VALUES(true)');
  await c.query('BEGIN'); await c.query('SELECT singleton FROM financial_control FOR UPDATE');
  const guard = new FinancialGuard(pool, [{ ...syntheticQuote('expiry'), validUntil: new Date(Date.now() + 200).toISOString() }]);
  const result = guard.authorize('expiry', { requestBytes: 1, pages: 1, outputTokens: 0 }).then(() => 'AUTHORIZED', error => (error as Error).message);
  await new Promise(resolve => setTimeout(resolve, 300));
  await c.query('COMMIT'); c.release();
  expect(await result).toBe('FINANCIAL_TRUSTED_QUOTE_REQUIRED');
});
it('uses UTC month boundaries independently of session timezone', async () => {
  const major = Math.floor(Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num) / 10000);
  expect(major).toBe(17);
  const c = await pool.connect();
  try {
    await c.query("SET TIME ZONE 'Pacific/Honolulu'");
    const rows = (await c.query(`SELECT financial_utc_period(t)::text AS period FROM unnest(ARRAY[
      '2026-12-01T00:00:00Z'::timestamptz, '2026-11-30T23:59:59.999Z'::timestamptz]) AS t`)).rows;
    expect(rows.map(r => r.period)).toEqual(['2026-12-01', '2026-11-01']);
  } finally { await c.query("SET TIME ZONE 'UTC'"); c.release(); }
});
it('retains unresolved old-period debt until explicit proof, without silently releasing on age', async () => {
  const id = randomUUID();
  await reservePaidRequest(pool, { id, cents: 500, scope: 'synthetic', evidence: 'synthetic' });
  await pool.query("INSERT INTO financial_periods(period,limit_cents,held_cents) VALUES('2000-01-01',500,500)");
  await pool.query("UPDATE financial_reservations SET period='2000-01-01',created_at='2000-01-01' WHERE id=$1", [id]);
  await pool.query("UPDATE financial_periods SET held_cents=0 WHERE period<>'2000-01-01'");
  await expect(reservePaidRequest(pool, { id: randomUUID(), cents: 1, scope: 'synthetic', evidence: 'synthetic' })).rejects.toThrow('FINANCIAL_PRIOR_PERIOD_UNRESOLVED');
  await reconcilePaidRequest(pool, { id, actualCents: 0, evidence: 'SYNTHETIC_PROVEN_NO_CHARGE' });
  await reservePaidRequest(pool, { id: randomUUID(), cents: 500, scope: 'synthetic', evidence: 'synthetic' });
});
it('serializes held plus spent at 500 integer EUR cents and never reauthorizes a reservation ID', async () => {
  const id = randomUUID();
  await reservePaidRequest(pool, { id, cents: 300, scope: 'synthetic', evidence: 'synthetic-quote' });
  await expect(reservePaidRequest(pool, { id, cents: 300, scope: 'synthetic', evidence: 'synthetic-quote' })).rejects.toThrow('FINANCIAL_RESERVATION_EXISTS');
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => reservePaidRequest(pool, { id: randomUUID(), cents: 200, scope: 'synthetic', evidence: 'synthetic-quote' })));
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect((await pool.query('SELECT sum(held_cents)::int AS held FROM financial_periods')).rows[0].held).toBe(500);
});
it('reconciles confirmed charges idempotently and freezes globally on underestimated cost', async () => {
  const id = randomUUID();
  await reservePaidRequest(pool, { id, cents: 100, scope: 'synthetic', evidence: 'synthetic-quote' });
  await reconcilePaidRequest(pool, { id, actualCents: 900, evidence: 'synthetic-confirmed-charge' });
  await reconcilePaidRequest(pool, { id, actualCents: 900, evidence: 'synthetic-confirmed-charge' });
  await expect(reconcilePaidRequest(pool, { id, actualCents: 0, evidence: 'different' })).rejects.toThrow('FINANCIAL_RECONCILIATION_CONFLICT');
  await expect(reservePaidRequest(pool, { id: randomUUID(), cents: 1, scope: 'synthetic', evidence: 'synthetic' })).rejects.toThrow('FINANCIAL_FROZEN');
  expect((await pool.query('SELECT spent_cents::int, held_cents::int FROM financial_periods')).rows[0]).toMatchObject({ spent_cents: 900, held_cents: 0 });
});
function child(): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--v8-pool-size=1', '--import', 'tsx', 'tests/helpers/financial-child.ts'], {
      env: { UV_THREADPOOL_SIZE: '1', GOMAXPROCS: '1', PATH: '/usr/local/bin:/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir(), DATABASE_URL: process.env['DATABASE_URL']! },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let error = ''; p.stderr.on('data', b => { error += String(b); });
    p.once('error', reject); p.once('close', code => { if (code === 0 || code === 3) resolve(code); else reject(new Error(error)); });
  });
}
it('admits only one independent process and remains held after process exit', async () => {
  const results = await Promise.all([child(), child(), child()]);
  expect(results.filter(c => c === 0)).toHaveLength(1);
  expect(results.filter(c => c === 3)).toHaveLength(2);
  expect(await child()).toBe(3);
});
const base = 'https://synthetic.invalid';
const ocrScope = `${base}/v1/projects/p/locations/eu/processors/ocr:process`;
const aiScope = `${base}/v1/projects/p/locations/eu/publishers/google/models/synthetic:generateContent`;
const syntheticOcr = { fullText: 'SYNTHETIC', pages: [{ pageNumber: 1, text: 'SYNTHETIC', confidence: 1 }], location: 'eu', schemaVersion: 'synthetic', processorVersion: 'synthetic' };
function ocr(guard: FinancialGuard, fetchImpl: typeof fetch): DocumentAiRest {
  return new DocumentAiRest({ baseUrl: base, projectId: 'p', location: 'eu', processorId: 'ocr', tokens: new StaticTokenProvider('synthetic'),
    financialGuard: guard, preflightScanner: syntheticPreflight }, { fetchImpl, baseDelayMs: 0 });
}
it.each(['server', 'lost-response', 'malformed'])('holds every OCR transport attempt on %s and denies the next retry before fetch', async mode => {
  let calls = 0;
  const observations: Array<{ redirect: unknown; held: number; snapshot: unknown }> = [];
  const fetchImpl: typeof fetch = async (_url, init) => {
    calls++;
    observations.push({ redirect: init?.redirect,
      held: (await pool.query('SELECT held_cents::int AS held FROM financial_periods')).rows[0].held,
      snapshot: (await pool.query('SELECT quote_snapshot FROM financial_reservations ORDER BY created_at DESC LIMIT 1')).rows[0].quote_snapshot });
    if (mode === 'lost-response') throw new Error('SYNTHETIC_LOST_RESPONSE');
    return new Response(mode === 'malformed' ? '{' : '{}', { status: mode === 'server' ? 503 : 200 });
  };
  await expect(ocr(syntheticGuard(pool, [ocrScope], 200), fetchImpl).process(Buffer.from('synthetic'), 'application/pdf')).rejects.toThrow(mode === 'malformed' ? 'INVALID_JSON_RESPONSE' : 'FINANCIAL_BUDGET_EXHAUSTED');
  expect(calls).toBe(mode === 'malformed' ? 1 : 2);
  observations.forEach((observation, i) => {
    expect(observation.redirect).toBe('error'); expect(observation.held).toBe((i + 1) * 200);
    expect(observation.snapshot).toMatchObject({ currency: 'EUR', upperBoundCents: 200 });
  });
  expect((await pool.query('SELECT count(*)::int AS count FROM financial_reservations WHERE actual_cents IS NULL')).rows[0].count).toBe(calls);
});
it('guards Vertex retries and sends explicit bounded generation configuration', async () => {
  let calls = 0;
  const ai = new VertexAiRest({ baseUrl: base, projectId: 'p', location: 'eu', modelId: 'synthetic', tokens: new StaticTokenProvider('synthetic'),
    financialGuard: syntheticGuard(pool, [aiScope], 300), maxOutputTokens: 100 }, { baseDelayMs: 0,
    fetchImpl: async (_url, init) => { calls++; expect(JSON.parse(init!.body as string).generationConfig).toMatchObject({ maxOutputTokens: 100, candidateCount: 1, thinkingConfig: { thinkingBudget: 0 } }); return new Response('{}', { status: 429 }); } });
  await expect(ai.extract(syntheticOcr, 'PASSPORT')).rejects.toThrow('FINANCIAL_BUDGET_EXHAUSTED');
  expect(calls).toBe(1);
});
it.each(['absent', 'expired', 'wrong-scope', 'bytes', 'pages', 'tokens', 'currency'])('denies unusable %s quote before transport', async mode => {
  const q = syntheticQuote(ocrScope);
  const quotes: unknown = mode === 'absent' ? [] : [{ ...q,
    ...(mode === 'expired' ? { validUntil: '2000-01-01T00:00:00Z' } : {}),
    ...(mode === 'wrong-scope' ? { scope: 'wrong' } : {}),
    ...(mode === 'bytes' ? { maxRequestBytes: 1 } : {}),
    ...(mode === 'pages' ? { maxPages: 1 } : {}),
    ...(mode === 'currency' ? { currency: 'USD' } : {}),
    ...(mode === 'tokens' ? { utf8BytesBoundInputTokens: false } : {}),
  }];
  let calls = 0;
  try {
    await ocr(new FinancialGuard(pool, quotes), async () => { calls++; return new Response('{}'); }).process(Buffer.from('synthetic'), 'application/pdf');
    throw new Error('UNEXPECTED_AUTHORIZATION');
  } catch (error) { expect((error as Error).message).not.toBe('UNEXPECTED_AUTHORIZATION'); }
  expect(calls).toBe(0);
  expect((await pool.query('SELECT count(*)::int AS count FROM financial_reservations')).rows[0].count).toBe(0);
});
