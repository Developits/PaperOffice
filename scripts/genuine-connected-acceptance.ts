// Genuine connected acceptance. Default preflight cannot authenticate or access any database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decryptField } from '../src/security/encryption.js';
import { readFile, stat, open } from 'node:fs/promises';
import pg from 'pg';
import { applyMigrations } from '../src/repositories/migrations.js';
import { ensureDefaultOwners } from '../src/repositories/records.js';
import { handleInboundMessage } from '../src/conversation/messages.js';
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

import { acceptancePlan, acceptancePdf, buildConnectedAcceptance } from '../src/runtime/connected-acceptance.js';
if (!process.argv[2] || process.argv[2] === '--preflight') {
  const plan = acceptancePlan();
  console.log(JSON.stringify({ ...plan, workspace: { owner: 'Own', spreadsheetId: '154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI', tab: 'GENUINE PROVIDER ACCEPTANCE V1', driveRoot: '1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH', requiredScopes: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/spreadsheets'], note: 'Existing grant may be broader; no OAuth scope changes. New synthetic tab and two synthetic documents only.' } }, null, 2)); process.exit(0);
}
assert.equal(process.argv[2], '--execute-approved');
assert.equal(process.argv.length, 3);
async function main() {
const approvalInfo = await stat('/run/acceptance/approval.json');
assert.ok(approvalInfo.isFile() && approvalInfo.size <= 32768 && (approvalInfo.mode & 0o077) === 0);
const approval = JSON.parse(await readFile('/run/acceptance/approval.json', 'utf8')) as { runId: string; approvalEvidence: string; quotes: unknown };
const keyInfo = await stat('/run/acceptance/evidence.key');
assert.equal(keyInfo.mode & 0o077, 0);
const key = await readFile('/run/acceptance/evidence.key');
assert.equal(key.length, 32);
const ledger = new pg.Pool({ host: '/ledger-socket', database: 'ocr_verification', user: 'verification', max: 1 });
const root = '/private/connected-acceptance';
const routes = {
  Own: { root: '1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH', spreadsheetId: '154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI', tab: 'GENUINE PROVIDER ACCEPTANCE V1' },
  Mukter: { root: '1Yc2DE-0nlNxDaEFNIFpOruny3s_Lj1x4', spreadsheetId: '1JD1MbyQXA15lgq7S21G3dFu2YZHo494WOOlZwt_AhB8', tab: 'GENUINE PROVIDER ACCEPTANCE V1' },
};
// Only these newly created DEMO resources. Never consult source/student sheets or .env.
const raw = JSON.parse(await readFile('/run/acceptance/workspace-token.json', 'utf8')) as Record<string, string>;
const tokens = new RefreshTokenProvider({ tokenUrl: 'https://oauth2.googleapis.com/token', clientId: raw.client_id!, clientSecret: raw.client_secret!, refreshToken: raw.refresh_token! });
async function api(url: string, method = 'GET', body?: unknown) {
  const response = await fetch(url, { method, redirect: 'error', headers: { authorization: 'Bearer ' + await tokens.getToken(), 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(`DEMO_GOOGLE_HTTP_${response.status}`);
  return await response.json() as Record<string, unknown>;
}
const pool = new pg.Pool({ host: '/acceptance-socket', database: 'po_genuine_acceptance', user: 'synthetic', max: 2 });
const now = new Date().toISOString();
const whatsapp = new RecordingWhatsappGateway();
const storage = new EncryptedFilesystemStorage(`${root}/staging`);
const drive = new DriveRestAdapter({ baseUrl: 'https://www.googleapis.com/drive/v3', tokens }, { retries: 0 });
const ownerSheets = buildOwnerSheets(JSON.stringify(Object.fromEntries(Object.entries(routes).map(([owner, route]) => [owner, { spreadsheetId: route.spreadsheetId, tab: route.tab }]))), tokens, 'https://sheets.googleapis.com/v4');
const sheets = ownerSheets.Own.sheets;
const ctx = { waHmacKey: key, passportHmacKey: key, fieldKey: key, tokenKey: key, keyVersion: 1, adminAllowlist: ['synthetic-admin'], sensitiveMediaEnabled: true, reviewDeferSeconds: 600, tempRetentionDays: 7, now };
let serial = 0;
const text = (from: string, value: string) => handleInboundMessage(pool, ctx, { kind: 'message', messageId: `SYNTHETIC_DEMO_${++serial}`, from, timestamp: now, type: 'text', text: value });
const { ai, ocr } = await buildConnectedAcceptance({ ledger, runId: approval.runId, approvalEvidence: approval.approvalEvidence, quotes: approval.quotes, keyPath: '/run/secrets/google/service-account.json', storage, evidenceKey: key });
// Durable exclusive invocation claim: never delete/reset after failure to obtain another paid run.
const claim = await open(`${root}/staging/evidence/${approval.runId}/execution.claim`, 'wx', 0o600);
await claim.writeFile(approval.runId); await claim.sync(); await claim.close();
const processor = createDomainJobProcessor({ pool, providers: { whatsapp, media: disabledMedia, ocr, ai, drive, sheets, ownerSheets, storage, scanner: { scan: async () => { throw new Error('DEMO_INTAKE_DISABLED'); } } }, storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: `${root}/staging`, maxFileBytes: 1024 * 1024, maxPages: 1, diskHighWatermark: 99, tempRetentionDays: 7, batchQuietSeconds: 0, reviewDeferSeconds: 600, serviceWindowHours: 24, approvedTemplates: [], spreadsheetId: routes.Own.spreadsheetId, sheetTabId: 'GENUINE PROVIDER ACCEPTANCE V1', now: () => new Date(now) });
async function sync(app: string, doc: string) {
  const row = (await pool.query("SELECT id FROM jobs WHERE application_id=$1 AND document_id=$2 AND kind='sync'", [app, doc])).rows[0];
  assert.ok(row, 'real handler must enqueue sync');
  assert.equal(await handleDomainJob(pool, { jobId: row.id, applicationId: app, documentId: doc, operation: 'sync' }, processor), true);
  assert.equal((await pool.query('SELECT state FROM documents WHERE id=$1', [doc])).rows[0].state, 'SAVED');
}
async function extractedReview(app: string, from: string, category: string) {
  const admitted = await handleInboundMessage(pool, ctx, { kind: 'message', messageId: `CONNECTED_${++serial}`, from,
    timestamp: now, type: 'document', mediaId: `fixture-${serial}`, mimeType: 'application/pdf', filename: 'SYNTHETIC.pdf' });
  assert.equal(admitted.kind, 'MEDIA_STAGED');
  const row = (await pool.query('SELECT id FROM documents WHERE application_id=$1 ORDER BY created_at DESC,queue_sequence DESC LIMIT 1', [app])).rows[0];
  assert.ok(row);
  const doc = row.id as string;
  const staging = `drafts/${app}/${doc}/original.bin`;
  await storage.put(staging, acceptancePdf(category), key);
  // The only fixture boundary before extraction is admitted/scanned staging, not candidates/reviews.
  await pool.query("UPDATE documents SET category=$2,state='STAGED' WHERE id=$1", [doc, category]);
  await pool.query("UPDATE document_parts SET staging_key=$2,scan_status='PASSED' WHERE document_id=$1", [doc, staging]);
  await processor({ id: `fixture-extract:${doc}`, applicationId: app, documentId: doc, kind: 'extract' });
  const review = (await pool.query("SELECT token_hmac FROM confirmations WHERE document_id=$1 AND status='OPEN'", [doc])).rows[0];
  assert.ok(review, 'production extraction and batch sweep must create review');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM extractions WHERE document_id=$1', [doc])).rows[0].n, 1);
  const candidates = (await pool.query('SELECT field_key,cipher_normalized_value FROM field_candidates WHERE extraction_id=(SELECT id FROM extractions WHERE document_id=$1)', [doc])).rows;
  const values = Object.fromEntries(candidates.map(c => [c.field_key, c.cipher_normalized_value ? decryptField(c.cipher_normalized_value, key) : '']));
  if (category === 'PASSPORT') { assert.equal(values.passport_number, 'DEMO000099'); assert.equal(values.nationality, 'BGD'); assert.ok(String(values.full_name).includes('SYNTHETIC')); }
  else { assert.equal(Number(values.hsc_gpa), 4.5); assert.equal(Number(values.hsc_grading_scale), 5); }
  return { doc, token: review.token_hmac as string };
}

try {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'po_genuine_acceptance');
  await applyMigrations(pool, 'migrations');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM applications')).rows[0].n, 0, 'single run only; do not overwrite previous evidence');
  for (const route of [routes.Own]) {
    const folder = await api(`https://www.googleapis.com/drive/v3/files/${route.root}?fields=id,name,mimeType`);
    assert.ok(String(folder.name).startsWith('PaperOffice DEMO'));
    const metadata = await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}?fields=spreadsheetId,properties(title),sheets(properties(title))`);
    assert.ok(JSON.stringify(metadata).includes('PaperOffice DEMO'));
    const tabs = metadata.sheets as { properties: { title: string } }[];
    assert.ok(!tabs.some(t => t.properties.title === route.tab), 'single-use connected demo tab');
    await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}:batchUpdate`, 'POST', { requests: [{ addSheet: { properties: { title: route.tab } } }] });
    const existing = await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}/values/'GENUINE%20PROVIDER%20ACCEPTANCE%20V1'!A1:CH3`);
    if (existing.values !== undefined) assert.deepEqual(existing.values, [[...SHEET_HEADERS]], 'only the exact setup header may already exist');
    await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}/values/'GENUINE%20PROVIDER%20ACCEPTANCE%20V1'!A1?valueInputOption=RAW`, 'PUT', { values: [[...SHEET_HEADERS]] });
    await new SheetsRestAdapter({ baseUrl: 'https://sheets.googleapis.com/v4', spreadsheetId: route.spreadsheetId, tab: route.tab, tokens }).validateHeaders();
  }
  await ensureDefaultOwners(pool, { own: routes.Own.root, mukter: routes.Mukter.root });
  const evidence: unknown[] = [];
  for (const owner of ['Own'] as const) {
    const from = `synthetic-student-${owner}`;
    const start = await text(from, 'START');
    const app = start.applicationId!;
    for (const cmd of ['PRIVACY_ACK', 'CONSENT_SENSITIVE', 'MASTER', 'YES', 'FAMILY']) await text(from, cmd);
    const passport = await extractedReview(app, from, 'PASSPORT');
    assert.equal((await text(from, `EDIT ${passport.token} full_name=SYNTHETIC DEMO STUDENT CORRECTED;passport_number=DEMO000099;nationality=BGD;issuing_country=BGD`)).kind, 'REVIEW_EDITED');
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
    assert.equal(Number(row?.get('HSC GPA')), 4.5);
    assert.equal(Number(row?.get('HSC Grading Scale')), 5);
    assert.equal(row?.get('Full Name'), 'SYNTHETIC DEMO STUDENT CORRECTED');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM sheet_rows WHERE student_id=$1', [receipt.student_id])).rows[0].n, 1);
    const rows = await api(`https://sheets.googleapis.com/v4/spreadsheets/${routes[owner].spreadsheetId}/values/'GENUINE%20PROVIDER%20ACCEPTANCE%20V1'!A2:A10`);
    assert.equal((rows.values as string[][]).length, 1);
    const folderId = row!.get('Drive Folder URL')!.split('/').at(-1)!;
    const studentFolder = await api(`https://www.googleapis.com/drive/v3/files/${folderId}?fields=id,parents`);
    const countryId = (studentFolder.parents as string[])[0];
    const countryFolder = await api(`https://www.googleapis.com/drive/v3/files/${countryId}?fields=id,name,parents`);
    assert.deepEqual(countryFolder.parents, [routes[owner].root]);
    const listing = await api(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed=false`)}&fields=files(id,name,size,parents),nextPageToken`);
    assert.equal(listing.nextPageToken, undefined);
    assert.equal((listing.files as unknown[]).length, 2);
    for (const f of listing.files as { id: string; name: string; parents: string[] }[]) {
      assert.deepEqual(f.parents, [folderId]);
      assert.ok((await drive.get(f.id))?.size);
      const response = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`, { redirect: 'error', headers: { authorization: 'Bearer ' + await tokens.getToken() } });
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(['PASSPORT', 'HSC_CERT'].some(c => createHash('sha256').update(bytes).digest('hex') === createHash('sha256').update(acceptancePdf(c)).digest('hex')));
    }
    evidence.push({ owner, applicationId: app, studentUuid: receipt.student_id, row: 2, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${routes[owner].spreadsheetId}/edit#gid=0&range=A2`, rootUrl: `https://drive.google.com/drive/folders/${routes[owner].root}`, folderUrl: row!.get('Drive Folder URL'), firstDocumentSaved: first?.get('Passport URL'), secondDocumentSaved: row!.get('HSC Certificate URL'), files: listing.files, rowValues: Object.fromEntries(row!) });
  }
  const receipt = { completedAt: new Date().toISOString(), OCR: 'GENUINE_PROVIDER', extraction: 'GENUINE_VERTEX', whatsapp: 'RECORDED_NOT_TRANSMITTED', paidTransmissions: 4, invoiceConfirmed: false, destinations: evidence, reservations: (await ledger.query('SELECT id,scope,reserved_cents,actual_cents FROM financial_reservations WHERE run_id=$1', [approval.runId])).rows };
  assert.equal(receipt.reservations.length, 4);
  await storage.put(`evidence/${approval.runId}/workflow.json`, Buffer.from(JSON.stringify(receipt)), key);
  console.log(JSON.stringify({ outcome: 'GENUINE_CONNECTED_ACCEPTANCE_SUCCEEDED', paidTransmissions: 4, evidenceEncrypted: true, invoiceConfirmed: false }));
} catch {
  console.error('GENUINE_ACCEPTANCE_FAILED_HOLDS_PRESERVED_NO_AUTOMATIC_RETRY');
  process.exitCode = 1;
} finally { await pool.end(); await ledger.end(); }
}
main().catch(() => { console.error('GENUINE_ACCEPTANCE_READINESS_DENIED_NO_AUTOMATIC_RETRY'); process.exit(1); });
