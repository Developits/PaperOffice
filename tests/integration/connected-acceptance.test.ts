import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, afterAll, beforeEach, it, expect } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool } from './helpers.js';
import { syntheticQuote } from '../helpers/financial.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { acceptancePdf, buildConnectedAcceptance, ACCEPTANCE_APPROVAL_SCOPE, ACCEPTANCE_VERTEX_SCOPE } from '../../src/runtime/connected-acceptance.js';
import { OCR_VERIFICATION_RUN_ID, OCR_VERIFICATION_SCOPE } from '../../src/runtime/synthetic-ocr-verification.js';
import { schemaSpecFor } from '../../src/schemas/documents.js';
import { notFound } from '../../src/schemas/extraction.js';
let pool: Pool, root: string, keyPath: string, storage: EncryptedFilesystemStorage;
const key = randomBytes(32);
const runId = '11111111-1111-4111-8111-111111111111';
const approvalEvidence = ACCEPTANCE_APPROVAL_SCOPE + ':SYNTHETIC_OFFLINE_APPROVAL_NOT_REAL';
beforeAll(async () => {
  pool = await migratedPool(); root = await mkdtemp(join(tmpdir(), 'connected-offline-')); storage = new EncryptedFilesystemStorage(root);
  keyPath = join(root, 'synthetic-key.json');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(keyPath, JSON.stringify({ client_email: 'synthetic@example.invalid', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), { mode: 0o600 });
});
afterAll(async () => { await pool.end(); await rm(root, { recursive: true, force: true }); });
beforeEach(async () => {
  await pool.query('TRUNCATE financial_reservations,financial_periods,financial_control CASCADE');
  await pool.query('DELETE FROM financial_runs');
  await pool.query('INSERT INTO financial_runs(id,authorization_evidence) VALUES($1,$2)', [runId, approvalEvidence]);
});
function config() { return { ledger: pool, runId, approvalEvidence, keyPath, storage, evidenceKey: key, quotes: [syntheticQuote(OCR_VERIFICATION_SCOPE, 20), { ...syntheticQuote(ACCEPTANCE_VERTEX_SCOPE, 20), maxOutputTokens: 4096 }] }; }
it('captures full OCR and Vertex bodies encrypted before parsing using real adapters and a shared cumulative ledger', async () => {
  const calls: string[] = [];
  const requests: string[] = [];
  const observedHolds: number[] = [];
  const provider = await buildConnectedAcceptance(config(), { fetchImpl: async (url, init) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'SYNTHETIC_TOKEN_MUST_NOT_CAPTURE', expires_in: 3600 }));
    calls.push(String(url)); observedHolds.push((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents);
    if (String(url) === OCR_VERIFICATION_SCOPE) return new Response(JSON.stringify({ document: { text: 'SYNTHETIC captured text', pages: [{}], otherLayout: 'complete raw evidence' } }));
    requests.push(String(init?.body));
    return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ schema_version: 'extract:v1', document_type: 'PASSPORT', fields: Object.fromEntries(schemaSpecFor('PASSPORT').fields.map(f => [f.key, notFound('synthetic absent')])), warnings: [] }) }] } }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100 }, extraProviderField: 'retained' }));
  } });
  const result = await provider.ocr.process(acceptancePdf('PASSPORT'), 'application/pdf');
  await provider.ai.extract(result, 'PASSPORT');
  expect(requests[0]).toContain('SYNTHETIC captured text');
  expect(calls).toEqual([OCR_VERIFICATION_SCOPE, ACCEPTANCE_VERTEX_SCOPE]); expect(observedHolds).toEqual([20, 40]);
  const files = (await storage.listKeys()).filter(p => p.startsWith('evidence/') && !p.endsWith('preflight.json'));
  expect(files).toHaveLength(2);
  const plain = await Promise.all(files.map(p => storage.read(p, key)));
  expect(plain.map(p => p.toString()).join()).toContain('complete raw evidence');
  expect(plain.map(p => p.toString()).join()).toContain('extraProviderField');
  expect(plain.map(p => p.toString()).join()).not.toContain('SYNTHETIC_TOKEN_MUST_NOT_CAPTURE');
  expect((await readFile(join(root, files[0]!))).includes(Buffer.from('SYNTHETIC captured text'))).toBe(false);
  await expect(buildConnectedAcceptance(config())).rejects.toThrow('ACCEPTANCE_APPROVAL_MISMATCH_OR_ALREADY_ATTEMPTED');
});
it('retains holds and full partial body when Vertex fails; never releases or falls back', async () => {
  let calls = 0;
  const provider = await buildConnectedAcceptance(config(), { fetchImpl: async url => {
    if (String(url) === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'synthetic', expires_in: 3600 }));
    calls++;
    return String(url) === OCR_VERIFICATION_SCOPE ? new Response(JSON.stringify({ document: { text: 'SYNTHETIC', pages: [{}] } })) : new Response('PRIVATE PARTIAL RESPONSE', { status: 503 });
  } });
  const result = await provider.ocr.process(acceptancePdf('HSC_CERT'), 'application/pdf');
  await expect(provider.ai.extract(result, 'HSC_CERT')).rejects.toThrow('PROVIDER_ERROR');
  expect(calls).toBe(2);
  expect((await pool.query('SELECT held_cents::int FROM financial_runs WHERE id=$1', [runId])).rows[0].held_cents).toBe(40);
});
it('denies the prior unresolved authorization, absent approval and failed evidence storage before authentication', async () => {
  let calls = 0;
  const options = { fetchImpl: async () => { calls++; return new Response('{}'); } };
  await expect(buildConnectedAcceptance({ ...config(), runId: OCR_VERIFICATION_RUN_ID }, options)).rejects.toThrow('ACCEPTANCE_FRESH_SCOPED_APPROVAL_REQUIRED');
  await expect(buildConnectedAcceptance({ ...config(), approvalEvidence: 'not-approved' }, options)).rejects.toThrow();
  await expect(buildConnectedAcceptance({ ...config(), storage: { ...storage, put: async () => { throw new Error('SYNTHETIC_NO_DISK'); } } as never }, options)).rejects.toThrow('SYNTHETIC_NO_DISK');
  expect(calls).toBe(0);
});
