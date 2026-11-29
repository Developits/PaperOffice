import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, afterAll, beforeEach, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool } from './helpers.js';
import { syntheticQuote } from '../helpers/financial.js';
import { runSyntheticOcrVerification, buildSyntheticOcrVerification, OCR_VERIFICATION_SCOPE, OCR_VERIFICATION_RUN_ID, OCR_VERIFICATION_APPROVAL, syntheticOcrPdf } from '../../src/runtime/synthetic-ocr-verification.js';
let pool: Pool;
let root: string;
let keyPath: string;
beforeAll(async () => {
  pool = await migratedPool(); root = await mkdtemp(join(tmpdir(), 'synthetic-production-auth-'));
  keyPath = join(root, 'synthetic-key.json');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(keyPath, JSON.stringify({ client_email: 'synthetic@example.invalid', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
});
afterAll(async () => { await pool.end(); await rm(root, { recursive: true, force: true }); });
beforeEach(async () => {
  await pool.query('TRUNCATE financial_reservations,financial_periods,financial_control CASCADE');
  await pool.query('DELETE FROM financial_runs');
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [OCR_VERIFICATION_RUN_ID, OCR_VERIFICATION_APPROVAL]);
});
function quotes(cents = 100) { return [{ ...syntheticQuote(OCR_VERIFICATION_SCOPE, cents), maxPages: 1 }]; }
it('uses production auth and real adapter, commits 100 cents before exactly one paid attempt and denies next invocation', async () => {
  const paid: unknown[] = [];
  let authCalls = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      authCalls++; return new Response(JSON.stringify({ access_token: 'synthetic', expires_in: 3600 }));
    }
    paid.push([String(url), JSON.parse(String(init?.body)), (await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [OCR_VERIFICATION_RUN_ID])).rows[0].held_cents]);
    return new Response(JSON.stringify({ document: { text: 'PAPEROFFICE SYNTHETIC OCR', pages: [{}] } }));
  };
  const config = { pool, keyPath, quotes: quotes() };
  const ocr = await buildSyntheticOcrVerification(config, { fetchImpl });
  expect((await ocr.process(syntheticOcrPdf(), 'application/pdf')).pages).toHaveLength(1);
  const next = await buildSyntheticOcrVerification(config, { fetchImpl });
  await expect(next.process(syntheticOcrPdf(), 'application/pdf')).rejects.toThrow('FINANCIAL_RUN_DENIED');
  expect(paid).toEqual([[OCR_VERIFICATION_SCOPE, { rawDocument: { content: syntheticOcrPdf().toString('base64'), mimeType: 'application/pdf' } }, 100]]);
  expect(authCalls).toBe(2);
});
it.each([{ quotes: [] }, { quotes: quotes(101) }, { quotes: [{ ...quotes()[0], maxPages: 2 }] }])('denies absent, over-approval or non-single-page quote before auth', async ({ quotes }) => {
  let calls = 0;
  await expect(buildSyntheticOcrVerification({ pool, keyPath, quotes }, { fetchImpl: async () => { calls++; return new Response('{}'); } })).rejects.toThrow();
  expect(calls).toBe(0);
});
it('refuses unapproved input rather than accepting arbitrary student files', async () => {
  let calls = 0;
  const ocr = await buildSyntheticOcrVerification({ pool, keyPath, quotes: quotes() }, { fetchImpl: async () => { calls++; return new Response('{}'); } });
  await expect(ocr.process(Buffer.from('untrusted'), 'application/pdf')).rejects.toThrow('FINANCIAL_PAGE_BOUND_UNVERIFIED');
  expect(calls).toBe(0);
});
it.each([401, 503, 'lost'])('retains the committed hold without retry for %s', async status => {
  let calls = 0;
  const ocr = await buildSyntheticOcrVerification({ pool, keyPath, quotes: quotes() }, { fetchImpl: async url => {
    if (String(url) === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'synthetic', expires_in: 3600 }));
    calls++; if (status === 'lost') throw new Error('SYNTHETIC_LOST_RESPONSE');
    return new Response('{}', { status: Number(status) });
  } });
  await expect(ocr.process(syntheticOcrPdf(), 'application/pdf')).rejects.toThrow();
  expect(calls).toBe(1);
  expect((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [OCR_VERIFICATION_RUN_ID])).rows[0].held_cents).toBe(100);
});
it('reports page count, provider request ID and durable reservation, not an invoice', async () => {
  const receipt = await runSyntheticOcrVerification({ pool, keyPath, quotes: quotes() }, { fetchImpl: async url => {
    if (String(url) === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'synthetic-secret-never-report', expires_in: 3600 }));
    return new Response(JSON.stringify({ document: { text: 'PAPEROFFICE SYNTHETIC OCR', pages: [{}] } }), { headers: { 'x-request-id': 'synthetic-request-id' } });
  } });
  expect(receipt).toMatchObject({ outcome: 'OCR_SUCCEEDED', pageCount: 1, providerRequestId: 'synthetic-request-id', invoiceConfirmed: false });
  expect(receipt.reservations).toHaveLength(1);
  expect(receipt.reservations[0]).toMatchObject({ reserved_cents: 100, actual_cents: null });
  expect(JSON.stringify(receipt)).not.toContain('synthetic-secret-never-report');
});
it('does not create an absent approval', async () => {
  await pool.query('DELETE FROM financial_runs');
  await expect(buildSyntheticOcrVerification({ pool, keyPath, quotes: quotes() })).rejects.toThrow('VERIFICATION_APPROVAL_MISMATCH');
  expect((await pool.query('SELECT count(*)::int FROM financial_runs')).rows[0].count).toBe(0);
});
