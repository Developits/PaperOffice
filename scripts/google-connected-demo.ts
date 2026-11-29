// Connected production extraction/confirmation/sync with explicit synthetic Vertex transport.
// No recorded real OCR body exists in the previous receipt. Never claim live extraction.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { applyMigrations } from '../src/repositories/migrations.js';
import { ensureDefaultOwners } from '../src/repositories/records.js';
import { handleInboundMessage } from '../src/conversation/messages.js';
import { VertexAiRest } from '../src/adapters/vertex-ai-rest.js';
import { FinancialGuard } from '../src/security/financial-guard.js';
import { schemaSpecFor } from '../src/schemas/documents.js';
import { notFound } from '../src/schemas/extraction.js';
import { RefreshTokenProvider } from '../src/adapters/google-auth.js';
import { DriveRestAdapter } from '../src/adapters/drive-rest.js';
import { SheetsRestAdapter } from '../src/adapters/sheets-rest.js';
import { SHEET_HEADERS } from '../src/adapters/google.mock.js';
import { EncryptedFilesystemStorage } from '../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../src/adapters/whatsapp.js';
import { disabledMedia } from '../src/runtime/disabled.js';
import { buildOwnerSheets } from '../src/runtime/owner-sheets.js';
import { createDomainJobProcessor } from '../src/jobs/processor.js';
import { handleDomainJob } from '../src/jobs/dispatcher.js';
import { syntheticOcrPdf } from '../src/runtime/synthetic-ocr-verification.js';

assert.equal(process.argv[2], '--execute-synthetic-vertex-demo');
const root = '/home/ubuntu/.hermes/cache/scratch/po-connected-demo';
const routes = {
  Own: { root: '1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH', spreadsheetId: '154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI', tab: 'CONNECTED SYNTHETIC AI V2' },
  Mukter: { root: '1Yc2DE-0nlNxDaEFNIFpOruny3s_Lj1x4', spreadsheetId: '1JD1MbyQXA15lgq7S21G3dFu2YZHo494WOOlZwt_AhB8', tab: 'CONNECTED SYNTHETIC AI V2' },
};
// Only these newly created DEMO resources. Never consult source/student sheets or .env.
const raw = JSON.parse(await readFile('/home/ubuntu/.hermes/google_token.json', 'utf8')) as Record<string, string>;
const tokens = new RefreshTokenProvider({ tokenUrl: 'https://oauth2.googleapis.com/token', clientId: raw.client_id!, clientSecret: raw.client_secret!, refreshToken: raw.refresh_token! });
async function api(url: string, method = 'GET', body?: unknown) {
  const response = await fetch(url, { method, redirect: 'error', headers: { authorization: `Bearer ${await tokens.getToken()}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(`DEMO_GOOGLE_HTTP_${response.status}`);
  return await response.json() as Record<string, unknown>;
}
const pool = new pg.Pool({ host: `${root}/socket`, database: 'po_connected_workflow_v2', user: 'synthetic', max: 2 });
const key = randomBytes(32);
const now = new Date().toISOString();
const whatsapp = new RecordingWhatsappGateway();
const storage = new EncryptedFilesystemStorage(`${root}/staging`);
const drive = new DriveRestAdapter({ baseUrl: 'https://www.googleapis.com/drive/v3', tokens }, { retries: 0 });
const ownerSheets = buildOwnerSheets(JSON.stringify(Object.fromEntries(Object.entries(routes).map(([owner, route]) => [owner, { spreadsheetId: route.spreadsheetId, tab: route.tab }]))), tokens, 'https://sheets.googleapis.com/v4');
const sheets = ownerSheets.Own.sheets;
const ctx = { waHmacKey: key, passportHmacKey: key, fieldKey: key, tokenKey: key, keyVersion: 1, adminAllowlist: ['synthetic-admin'], sensitiveMediaEnabled: true, reviewDeferSeconds: 600, tempRetentionDays: 7, now };
let serial = 0;
const text = (from: string, value: string) => handleInboundMessage(pool, ctx, { kind: 'message', messageId: `SYNTHETIC_DEMO_${++serial}`, from, timestamp: now, type: 'text', text: value });
// Synthetic transport only: exercises the actual Vertex REST request/response path, not live AI.
const syntheticScope = 'https://synthetic-vertex.invalid/v1/projects/synthetic/locations/eu/publishers/google/models/SYNTHETIC_VERTEX_FIXTURE:generateContent';
let fixtureType = 'PASSPORT';
let vertexRequests = 0;
const ai = new VertexAiRest({
  baseUrl: 'https://synthetic-vertex.invalid', projectId: 'synthetic', location: 'eu', modelId: 'SYNTHETIC_VERTEX_FIXTURE',
  tokens: { getToken: async () => 'synthetic-only' }, maxOutputTokens: 4096,
  financialGuard: new FinancialGuard(pool, [{ scope: syntheticScope, currency: 'EUR', upperBoundCents: 1,
    evidence: 'SYNTHETIC_TRANSPORT_ONLY_NO_BILLING', validUntil: new Date(Date.now() + 3600000).toISOString(),
    maxRequestBytes: 100000, maxPages: 1, maxInputTokens: 100000, maxOutputTokens: 4096,
    utf8BytesBoundInputTokens: true, includesAllBillableUsage: true }]),
}, { retries: 0, fetchImpl: async (url, init) => {
  assert.equal(String(url), syntheticScope);
  assert.ok(String(init?.body).includes('SYNTHETIC OCR FIXTURE; no identity facts present'));
  vertexRequests++;
  const envelope = { schema_version: 'extract:v1', document_type: fixtureType,
    fields: Object.fromEntries(schemaSpecFor(fixtureType).fields.map(f => [f.key, notFound('No such fact in the synthetic OCR fixture')])), warnings: [] };
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(envelope) }] } }] }), { status: 200 });
} });
const ocr = { schemaVersion: 'SYNTHETIC_NOT_RECORDED_REAL_OCR', process: async () => ({
  schemaVersion: 'SYNTHETIC_NOT_RECORDED_REAL_OCR', processorVersion: 'SYNTHETIC', location: 'eu',
  fullText: 'SYNTHETIC OCR FIXTURE; no identity facts present',
  pages: [{ pageNumber: 1, text: 'SYNTHETIC OCR FIXTURE; no identity facts present', confidence: 1 }],
}) };
const processor = createDomainJobProcessor({ pool, providers: { whatsapp, media: disabledMedia, ocr, ai, drive, sheets, ownerSheets, storage, scanner: { scan: async () => { throw new Error('DEMO_INTAKE_DISABLED'); } } }, storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: `${root}/staging`, maxFileBytes: 1024 * 1024, maxPages: 1, diskHighWatermark: 99, tempRetentionDays: 7, batchQuietSeconds: 0, reviewDeferSeconds: 600, serviceWindowHours: 24, approvedTemplates: [], spreadsheetId: routes.Own.spreadsheetId, sheetTabId: 'CONNECTED SYNTHETIC AI V2', now: () => new Date(now) });
async function sync(app: string, doc: string) {
  const row = (await pool.query("SELECT id FROM jobs WHERE application_id=$1 AND document_id=$2 AND kind='sync'", [app, doc])).rows[0];
  assert.ok(row, 'real handler must enqueue sync');
  assert.equal(await handleDomainJob(pool, { jobId: row.id, applicationId: app, documentId: doc, operation: 'sync' }, processor), true);
  assert.equal((await pool.query('SELECT state FROM documents WHERE id=$1', [doc])).rows[0].state, 'SAVED');
}
async function extractedReview(app: string, from: string, category: string) {
  fixtureType = category;
  const admitted = await handleInboundMessage(pool, ctx, { kind: 'message', messageId: `CONNECTED_${++serial}`, from,
    timestamp: now, type: 'document', mediaId: `fixture-${serial}`, mimeType: 'application/pdf', filename: 'SYNTHETIC.pdf' });
  assert.equal(admitted.kind, 'MEDIA_STAGED');
  const row = (await pool.query('SELECT id FROM documents WHERE application_id=$1 ORDER BY created_at DESC,queue_sequence DESC LIMIT 1', [app])).rows[0];
  assert.ok(row);
  const doc = row.id as string;
  const staging = `drafts/${app}/${doc}/original.bin`;
  await storage.put(staging, syntheticOcrPdf(), key);
  // The only fixture boundary before extraction is admitted/scanned staging, not candidates/reviews.
  await pool.query("UPDATE documents SET category=$2,state='STAGED' WHERE id=$1", [doc, category]);
  await pool.query("UPDATE document_parts SET staging_key=$2,scan_status='PASSED' WHERE document_id=$1", [doc, staging]);
  await processor({ id: `fixture-extract:${doc}`, applicationId: app, documentId: doc, kind: 'extract' });
  const review = (await pool.query("SELECT token_hmac FROM confirmations WHERE document_id=$1 AND status='OPEN'", [doc])).rows[0];
  assert.ok(review, 'production extraction and batch sweep must create review');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM extractions WHERE document_id=$1', [doc])).rows[0].n, 1);
  return { doc, token: review.token_hmac as string };
}

try {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'po_connected_workflow_v2');
  await applyMigrations(pool, 'migrations');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM applications')).rows[0].n, 0, 'single run only; do not overwrite previous evidence');
  for (const route of Object.values(routes)) {
    const folder = await api(`https://www.googleapis.com/drive/v3/files/${route.root}?fields=id,name,mimeType`);
    assert.ok(String(folder.name).startsWith('PaperOffice DEMO'));
    const metadata = await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}?fields=spreadsheetId,properties(title),sheets(properties(title))`);
    assert.ok(JSON.stringify(metadata).includes('PaperOffice DEMO'));
    const tabs = metadata.sheets as { properties: { title: string } }[];
    assert.ok(!tabs.some(t => t.properties.title === route.tab), 'single-use connected demo tab');
    await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}:batchUpdate`, 'POST', { requests: [{ addSheet: { properties: { title: route.tab } } }] });
    const existing = await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}/values/'CONNECTED%20SYNTHETIC%20AI%20V2'!A1:CH3`);
    if (existing.values !== undefined) assert.deepEqual(existing.values, [[...SHEET_HEADERS]], 'only the exact setup header may already exist');
    await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}/values/'CONNECTED%20SYNTHETIC%20AI%20V2'!A1?valueInputOption=RAW`, 'PUT', { values: [[...SHEET_HEADERS]] });
    await new SheetsRestAdapter({ baseUrl: 'https://sheets.googleapis.com/v4', spreadsheetId: route.spreadsheetId, tab: route.tab, tokens }).validateHeaders();
  }
  await ensureDefaultOwners(pool, { own: routes.Own.root, mukter: routes.Mukter.root });
  const evidence: unknown[] = [];
  for (const owner of ['Own', 'Mukter'] as const) {
    const from = `synthetic-student-${owner}`;
    const start = await text(from, 'START');
    const app = start.applicationId!;
    for (const cmd of ['PRIVACY_ACK', 'CONSENT_SENSITIVE', 'MASTER', 'YES', 'FAMILY']) await text(from, cmd);
    const passport = await extractedReview(app, from, 'PASSPORT');
    assert.equal((await text(from, `CONFIRM ${passport.token}`)).kind, 'POLICY_BLOCKED', 'missing identity must not confirm');
    assert.equal((await text(from, `EDIT ${passport.token} full_name=CONNECTED SYNTHETIC AI ${owner};passport_number=DEMO${owner.toUpperCase()}0002;nationality=BGD;issuing_country=BGD`)).kind, 'REVIEW_EDITED');
    passport.token = (await pool.query("SELECT token_hmac FROM confirmations WHERE document_id=$1 AND status='OPEN'", [passport.doc])).rows[0].token_hmac;

    assert.equal((await text(from, `CONFIRM ${passport.token}`)).kind, 'REVIEW_CONFIRMED');
    assert.equal((await pool.query('SELECT status FROM applications WHERE id=$1', [app])).rows[0].status, 'AWAITING_OWNER_APPROVAL');
    assert.equal(await ownerSheets[owner].sheets.readRow(2), null, 'no row before approval');
    const request = (await pool.query('SELECT id,token_hmac FROM owner_assignment_requests WHERE application_id=$1', [app])).rows[0];
    assert.ok(request, 'student confirmation creates admin assignment request');
    assert.equal((await text('synthetic-admin', `APPROVE ${request.id} ${request.token_hmac} ${owner}`)).accepted, true);
    await sync(app, passport.doc);
    const receipt = (await pool.query('SELECT * FROM sheet_rows WHERE student_id=(SELECT student_id FROM applications WHERE id=$1)', [app])).rows[0];
    assert.equal(receipt.spreadsheet_id, routes[owner].spreadsheetId);
    assert.equal(receipt.row_number, 2);
    const first = await ownerSheets[owner].sheets.readRow(2);
    assert.equal(first?.get('Owner'), owner);
    assert.ok(first?.get('Passport URL'));
    const hsc = await extractedReview(app, from, 'HSC_CERT');
    assert.equal((await text(from, `CONFIRM ${hsc.token}`)).kind, 'REVIEW_CONFIRMED');
    await sync(app, hsc.doc);
    const row = await ownerSheets[owner].sheets.readRow(2);
    assert.equal(row?.get('Student UUID'), receipt.student_id);
    assert.ok(row?.get('Passport URL'));
    assert.ok(row?.get('HSC Certificate URL'));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM sheet_rows WHERE student_id=$1', [receipt.student_id])).rows[0].n, 1);
    const rows = await api(`https://sheets.googleapis.com/v4/spreadsheets/${routes[owner].spreadsheetId}/values/'CONNECTED%20SYNTHETIC%20AI%20V2'!A2:A10`);
    assert.equal((rows.values as string[][]).length, 1);
    const folderId = row!.get('Drive Folder URL')!.split('/').at(-1)!;
    const listing = await api(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed=false`)}&fields=files(id,name,size,parents),nextPageToken`);
    assert.equal(listing.nextPageToken, undefined);
    assert.equal((listing.files as unknown[]).length, 2);
    for (const f of listing.files as { id: string }[]) assert.ok((await drive.get(f.id))?.size);
    evidence.push({ owner, applicationId: app, studentUuid: receipt.student_id, row: 2, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${routes[owner].spreadsheetId}/edit#gid=0&range=A2`, rootUrl: `https://drive.google.com/drive/folders/${routes[owner].root}`, folderUrl: row!.get('Drive Folder URL'), firstDocumentSaved: first?.get('Passport URL'), secondDocumentSaved: row!.get('HSC Certificate URL'), files: listing.files, rowValues: Object.fromEntries(row!) });
  }
  const receipt = { completedAt: new Date().toISOString(), OCR: 'SYNTHETIC_FIXTURE_NOT_RECORDED_REAL_RESPONSE', extraction: 'PRODUCTION_VERTEX_ADAPTER_SYNTHETIC_ALL_MISSING_RESPONSE_STUDENT_CORRECTIONS', vertexRequests, recordedRealOcrReplay: false, whatsapp: 'RECORDED_NOT_TRANSMITTED', paidTransmissions: 0, realApplicationHandlers: true, realJobDispatcherProcessor: true, realGoogleDriveSheets: true, destinations: evidence, syncStates: (await pool.query('SELECT state,count(*)::int AS count FROM sync_jobs GROUP BY state')).rows };
  await writeFile(`${root}/receipt.json`, JSON.stringify(receipt, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(receipt, null, 2));
} catch (error) {
  console.error('DEMO_WORKFLOW_FAILED', error instanceof Error ? error.message : 'UNKNOWN');
  console.error(JSON.stringify((await pool.query("SELECT state,last_error_code FROM jobs WHERE kind='sync'").catch(() => ({ rows: [] }))).rows));
  process.exitCode = 1;
} finally { await pool.end(); }
