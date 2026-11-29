// Explicit synthetic Workspace acceptance; NOT live OCR, AI, WhatsApp or public intake.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';
import { applyMigrations } from '../src/repositories/migrations.js';
import { ensureDefaultOwners } from '../src/repositories/records.js';
import { handleInboundMessage } from '../src/conversation/messages.js';
import { encryptField } from '../src/security/encryption.js';
import { hmacToken } from '../src/security/hmac.js';
import { RefreshTokenProvider } from '../src/adapters/google-auth.js';
import { DriveRestAdapter } from '../src/adapters/drive-rest.js';
import { SheetsRestAdapter } from '../src/adapters/sheets-rest.js';
import { SHEET_HEADERS } from '../src/adapters/google.mock.js';
import { EncryptedFilesystemStorage } from '../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../src/adapters/whatsapp.js';
import { disabledMedia, disabledOcr, disabledAi } from '../src/runtime/disabled.js';
import { buildOwnerSheets } from '../src/runtime/owner-sheets.js';
import { createDomainJobProcessor } from '../src/jobs/processor.js';
import { handleDomainJob } from '../src/jobs/dispatcher.js';
import { syntheticOcrPdf } from '../src/runtime/synthetic-ocr-verification.js';

assert.equal(process.argv[2], '--execute-synthetic-demo');
const root = '/home/ubuntu/.hermes/cache/scratch/po-google-demo';
const routes = {
  Own: { root: '1q7C79rNxNR-I1hTHzzLFbkCgOkAirqzH', spreadsheetId: '154U48uNhk25oqp5xDQztu1jIDwbFZTaGFArzjyC-YVI', tab: 'SYNTHETIC DEMO' },
  Mukter: { root: '1Yc2DE-0nlNxDaEFNIFpOruny3s_Lj1x4', spreadsheetId: '1JD1MbyQXA15lgq7S21G3dFu2YZHo494WOOlZwt_AhB8', tab: 'SYNTHETIC DEMO' },
};
// Only these newly created DEMO resources. Never consult source/student sheets or .env.
const raw = JSON.parse(await readFile('/home/ubuntu/.hermes/google_token.json', 'utf8')) as Record<string, string>;
const tokens = new RefreshTokenProvider({ tokenUrl: 'https://oauth2.googleapis.com/token', clientId: raw.client_id!, clientSecret: raw.client_secret!, refreshToken: raw.refresh_token! });
async function api(url: string, method = 'GET', body?: unknown) {
  const response = await fetch(url, { method, redirect: 'error', headers: { authorization: `Bearer ${await tokens.getToken()}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(`DEMO_GOOGLE_HTTP_${response.status}`);
  return await response.json() as Record<string, unknown>;
}
const pool = new pg.Pool({ host: `${root}/socket`, database: 'po_demo_workflow', user: 'synthetic', max: 2 });
const key = randomBytes(32);
const now = new Date().toISOString();
const expires = new Date(Date.now() + 3600000).toISOString();
const whatsapp = new RecordingWhatsappGateway();
const storage = new EncryptedFilesystemStorage(`${root}/staging`);
const drive = new DriveRestAdapter({ baseUrl: 'https://www.googleapis.com/drive/v3', tokens }, { retries: 0 });
const ownerSheets = buildOwnerSheets(JSON.stringify(Object.fromEntries(Object.entries(routes).map(([owner, route]) => [owner, { spreadsheetId: route.spreadsheetId, tab: route.tab }]))), tokens, 'https://sheets.googleapis.com/v4');
const sheets = ownerSheets.Own.sheets;
const ctx = { waHmacKey: key, passportHmacKey: key, fieldKey: key, tokenKey: key, keyVersion: 1, adminAllowlist: ['synthetic-admin'], sensitiveMediaEnabled: true, reviewDeferSeconds: 600, tempRetentionDays: 7, now };
let serial = 0;
const text = (from: string, value: string) => handleInboundMessage(pool, ctx, { kind: 'message', messageId: `SYNTHETIC_DEMO_${++serial}`, from, timestamp: now, type: 'text', text: value });
const processor = createDomainJobProcessor({ pool, providers: { whatsapp, media: disabledMedia, ocr: disabledOcr, ai: disabledAi, drive, sheets, ownerSheets, storage, scanner: { scan: async () => { throw new Error('DEMO_INTAKE_DISABLED'); } } }, storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: `${root}/staging`, maxFileBytes: 1024 * 1024, maxPages: 1, diskHighWatermark: 99, tempRetentionDays: 7, batchQuietSeconds: 0, reviewDeferSeconds: 600, serviceWindowHours: 24, approvedTemplates: [], spreadsheetId: routes.Own.spreadsheetId, sheetTabId: 'SYNTHETIC DEMO', now: () => new Date(now) });
async function sync(app: string, doc: string) {
  const row = (await pool.query("SELECT id FROM jobs WHERE application_id=$1 AND document_id=$2 AND kind='sync'", [app, doc])).rows[0];
  assert.ok(row, 'real handler must enqueue sync');
  assert.equal(await handleDomainJob(pool, { jobId: row.id, applicationId: app, documentId: doc, operation: 'sync' }, processor), true);
  assert.equal((await pool.query('SELECT state FROM documents WHERE id=$1', [doc])).rows[0].state, 'SAVED');
}
async function seedReview(app: string, contact: string, category: string, snapshot: Record<string, string>) {
  // Explicit seeded extraction boundary: OCR_NOT_LIVE. No fabricated provider result.
  const doc = `SYNTHETIC_DEMO:${app}:${category}`;
  const review = `review:${doc}`;
  const token = hmacToken(key, review);
  await pool.query("INSERT INTO documents (id,application_id,category,state,created_at,updated_at) VALUES ($1,$2,$3,'AWAITING_CONFIRMATION',$4,$4)", [doc, app, category, now]);
  const staging = `drafts/${doc}/original.bin`;
  await storage.put(staging, syntheticOcrPdf(), key);
  await pool.query("INSERT INTO document_parts (id,document_id,part_code,staging_key,mime_type,scan_status,created_at) VALUES ($1,$2,'SINGLE',$3,'application/pdf','PASSED',$4)", [`part:${doc}`, doc, staging, now]);
  await pool.query("INSERT INTO confirmations (id,application_id,document_id,document_revision,contact_id,token_hmac,status,cipher_approved_snapshot,expires_at,created_at) VALUES ($1,$2,$3,1,$4,$5,'OPEN',$6,$7,$8)", [review, app, doc, contact, token, encryptField(JSON.stringify(snapshot), key, 1), expires, now]);
  return { doc, token };
}
try {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'po_demo_workflow');
  await applyMigrations(pool, 'migrations');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM applications')).rows[0].n, 0, 'single run only; do not overwrite previous evidence');
  for (const route of Object.values(routes)) {
    const folder = await api(`https://www.googleapis.com/drive/v3/files/${route.root}?fields=id,name,mimeType`);
    assert.ok(String(folder.name).startsWith('PaperOffice DEMO'));
    const metadata = await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}?fields=spreadsheetId,properties(title),sheets(properties(title))`);
    assert.ok(JSON.stringify(metadata).includes('PaperOffice DEMO'));
    const existing = await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}/values/'SYNTHETIC%20DEMO'!A1:CH3`);
    if (existing.values !== undefined) assert.deepEqual(existing.values, [[...SHEET_HEADERS]], 'only the exact setup header may already exist');
    await api(`https://sheets.googleapis.com/v4/spreadsheets/${route.spreadsheetId}/values/'SYNTHETIC%20DEMO'!A1?valueInputOption=RAW`, 'PUT', { values: [[...SHEET_HEADERS]] });
    await new SheetsRestAdapter({ baseUrl: 'https://sheets.googleapis.com/v4', spreadsheetId: route.spreadsheetId, tab: route.tab, tokens }).validateHeaders();
  }
  await ensureDefaultOwners(pool, { own: routes.Own.root, mukter: routes.Mukter.root });
  const evidence: unknown[] = [];
  for (const owner of ['Own', 'Mukter'] as const) {
    const from = `synthetic-student-${owner}`;
    const start = await text(from, 'START');
    const app = start.applicationId!;
    const contact = start.contactId;
    for (const cmd of ['PRIVACY_ACK', 'CONSENT_SENSITIVE', 'MASTER', 'YES', 'FAMILY']) await text(from, cmd);
    const passport = await seedReview(app, contact, 'PASSPORT', { full_name: `SYNTHETIC DEMO ${owner} OCR NOT LIVE`, given_names: 'SYNTHETIC DEMO', surname: owner, passport_number: `DEMO${owner.toUpperCase()}0001`, nationality: 'BGD', issuing_country: 'BGD' });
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
    const hsc = await seedReview(app, contact, 'HSC_CERT', { hsc_gpa: '5', hsc_grading_scale: '5', hsc_passing_year: '2021', hsc_institution: 'SYNTHETIC DEMO BOARD' });
    assert.equal((await text(from, `CONFIRM ${hsc.token}`)).kind, 'REVIEW_CONFIRMED');
    await sync(app, hsc.doc);
    const row = await ownerSheets[owner].sheets.readRow(2);
    assert.equal(row?.get('Student UUID'), receipt.student_id);
    assert.ok(row?.get('Passport URL'));
    assert.ok(row?.get('HSC Certificate URL'));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM sheet_rows WHERE student_id=$1', [receipt.student_id])).rows[0].n, 1);
    const rows = await api(`https://sheets.googleapis.com/v4/spreadsheets/${routes[owner].spreadsheetId}/values/'SYNTHETIC%20DEMO'!A2:A10`);
    assert.equal((rows.values as string[][]).length, 1);
    const folderId = row!.get('Drive Folder URL')!.split('/').at(-1)!;
    const listing = await api(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed=false`)}&fields=files(id,name,size,parents),nextPageToken`);
    assert.equal(listing.nextPageToken, undefined);
    assert.equal((listing.files as unknown[]).length, 2);
    for (const f of listing.files as { id: string }[]) assert.ok((await drive.get(f.id))?.size);
    evidence.push({ owner, applicationId: app, studentUuid: receipt.student_id, row: 2, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${routes[owner].spreadsheetId}/edit#gid=0&range=A2`, rootUrl: `https://drive.google.com/drive/folders/${routes[owner].root}`, folderUrl: row!.get('Drive Folder URL'), firstDocumentSaved: first?.get('Passport URL'), secondDocumentSaved: row!.get('HSC Certificate URL'), files: listing.files, rowValues: Object.fromEntries(row!) });
  }
  const receipt = { completedAt: new Date().toISOString(), OCR: 'NOT_LIVE', extraction: 'EXPLICIT_SYNTHETIC_SEEDED_REVIEW', whatsapp: 'RECORDED_NOT_TRANSMITTED', paidTransmissions: 0, realApplicationHandlers: true, realJobDispatcherProcessor: true, realGoogleDriveSheets: true, destinations: evidence, syncStates: (await pool.query('SELECT state,count(*)::int AS count FROM sync_jobs GROUP BY state')).rows };
  await writeFile(`${root}/receipt.json`, JSON.stringify(receipt, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(receipt, null, 2));
} catch (error) {
  console.error('DEMO_WORKFLOW_FAILED', error instanceof Error ? error.message : 'UNKNOWN');
  console.error(JSON.stringify((await pool.query("SELECT state,last_error_code FROM jobs WHERE kind='sync'").catch(() => ({ rows: [] }))).rows));
  process.exitCode = 1;
} finally { await pool.end(); }
