import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { startFakeServer, type FakeServer } from '../helpers/fake-provider-server.js';
import { DriveRestAdapter } from '../../src/adapters/drive-rest.js';
import { SheetsRestAdapter } from '../../src/adapters/sheets-rest.js';
import { SHEET_HEADERS } from '../../src/adapters/google.mock.js';
import { StaticTokenProvider } from '../../src/adapters/google-auth.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockMediaProvider } from '../../src/adapters/media.js';
import { MockDocumentAi } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { ensureDefaultOwners } from '../../src/repositories/records.js';
import { withTransaction } from '../../src/repositories/db.js';
import { enqueueJob } from '../../src/repositories/ledger.js';
import { buildOwnerSheets } from '../../src/runtime/owner-sheets.js';
import { encryptField } from '../../src/security/encryption.js';
import { hmacToken } from '../../src/security/hmac.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';

let pool: Pool;
let fake: FakeServer;
let root: string;
const key = randomBytes(32);
const now = '2026-11-27T00:00:00.000Z';
const sheetId = 'SYNTHETIC_OWN_DEMO_NOT_STUDENT_SOURCE';
const mukterSheetId = 'SYNTHETIC_MUKTER_DEMO_NOT_STUDENT_SOURCE';
const tab = 'SYNTHETIC DEMO';
const files = new Map<string, { id: string; name: string; parents: string[]; size?: number; appProperties?: { case_key: string } }>();
const rows = new Map<number, string[]>();
const mukterRows = new Map<number, string[]>();
let serial = 0;
let failSheet = false;

beforeAll(async () => {
  pool = await migratedPool();
  await resetDomainData(pool);
  root = await mkdtemp(join(tmpdir(), 'synthetic-owner-routing-'));
  fake = await startFakeServer((req) => {
    const url = new URL(req.url, 'http://synthetic.invalid');
    const destinationRows = url.pathname.includes(mukterSheetId) ? mukterRows : rows;
    if (url.pathname === '/drive/v3/files/generateIds') return { status: 200, body: { ids: [`SYNTHETIC_FILE_${++serial}`] } };
    if (url.pathname === '/drive/v3/files' && req.method === 'GET') {
      const q = url.searchParams.get('q') ?? '';
      const caseKey = /value='([^']+)'/.exec(q)?.[1];
      const parent = /'([^']+)' in parents/.exec(q)?.[1];
      const matches = [...files.values()].filter((f) => f.parents.includes(parent ?? '') && (caseKey ? f.appProperties?.case_key === caseKey : q.includes(`name='${f.name}'`)));
      return { status: 200, body: { files: matches } };
    }
    if (url.pathname === '/drive/v3/files' && req.method === 'POST') {
      const f = JSON.parse(req.body) as typeof files extends Map<string, infer V> ? V : never;
      files.set(f.id, f);
      return { status: 200, body: { id: f.id } };
    }
    if (url.pathname.startsWith('/drive/v3/files/')) {
      const f = files.get(url.pathname.split('/').at(-1)!);
      return { status: f ? 200 : 404, body: f ?? {} };
    }
    if (url.pathname === '/upload/drive/v3/files') {
      const f = JSON.parse(req.body) as { id: string; name: string; parents: string[] };
      files.set(f.id, f);
      return { status: 200, body: {}, headers: { location: `${fake.baseUrl}/SYNTHETIC_SESSION/${f.id}` } };
    }
    if (url.pathname.startsWith('/SYNTHETIC_SESSION/')) {
      const f = files.get(url.pathname.split('/').at(-1)!)!;
      f.size = Buffer.byteLength(req.body);
      return { status: 200, body: f };
    }
    if ([sheetId, mukterSheetId].some((id) => url.pathname.startsWith(`/v4/spreadsheets/${id}/values/`))) {
      const range = decodeURIComponent(url.pathname.split('/values/')[1]!);
      if (range.endsWith('!1:1')) return { status: 200, body: { values: [[...SHEET_HEADERS]] } };
      const n = Number(/!(\d+):/.exec(range)?.[1]);
      return { status: 200, body: { values: destinationRows.has(n) ? [destinationRows.get(n)] : [] } };
    }
    if ([sheetId, mukterSheetId].some((id) => url.pathname === `/v4/spreadsheets/${id}/values:batchUpdate`)) {
      if (failSheet) return { status: 503, body: {} };
      const payload = JSON.parse(req.body) as { valueInputOption: string; data: { range: string; values: string[][] }[] };
      expect(payload.valueInputOption).toBe('RAW');
      for (const cell of payload.data) {
        const match = /^'SYNTHETIC DEMO'!([A-Z]+)(\d+)$/.exec(cell.range)!;
        let col = 0;
        for (const c of match[1]!) col = col * 26 + c.charCodeAt(0) - 64;
        const n = Number(match[2]);
        const row = destinationRows.get(n) ?? [];
        row[col - 1] = cell.values[0]![0]!;
        destinationRows.set(n, row);
      }
      return { status: 200, body: {} };
    }
    throw new Error(`UNEXPECTED_SYNTHETIC_ROUTE ${req.method} ${url.pathname}`);
  });
});
afterAll(async () => { await fake?.close(); await pool?.end(); if (root) await rm(root, { recursive: true, force: true }); });

it('quotes exact Sheets tab titles in the Google A1 HTTP contract', async () => {
  const local = await startFakeServer(() => ({ status: 200, body: { values: [] } }));
  try {
    const adapter = new SheetsRestAdapter({ baseUrl: `${local.baseUrl}/v4`, spreadsheetId: 'SYNTHETIC_EXACT_ID', tab: "Synthetic's Demo", tokens: new StaticTokenProvider('synthetic-only') });
    await adapter.updateCells(2, { 'Student UUID': 'SYNTHETIC_UUID' });
    expect(JSON.parse(local.requests[0]!.body)).toMatchObject({ data: [{ range: "'Synthetic''s Demo'!A2" }] });
    await adapter.readRow(2);
    expect(decodeURIComponent(local.requests[1]!.url)).toContain("'Synthetic''s Demo'!2:2");
  } finally { await local.close(); }
});

it('does not reuse case-key folders outside the configured parent hierarchy', async () => {
  const scoped = await startFakeServer((req) => {
    const url = new URL(req.url, 'http://synthetic.invalid');
    if (url.pathname.endsWith('/generateIds')) return { status: 200, body: { ids: ['SYNTHETIC_NEW_FOLDER'] } };
    if (req.method === 'POST') return { status: 200, body: { id: 'SYNTHETIC_NEW_FOLDER' } };
    if (url.pathname.endsWith('/SYNTHETIC_NEW_FOLDER')) return { status: 200, body: { id: 'SYNTHETIC_NEW_FOLDER' } };
    const q = url.searchParams.get('q') ?? '';
    return { status: 200, body: { files: q.includes(' in parents') ? [] : [{ id: 'SYNTHETIC_FOREIGN_FOLDER' }] } };
  });
  try {
    const adapter = new DriveRestAdapter({ baseUrl: `${scoped.baseUrl}/drive/v3`, tokens: new StaticTokenProvider('synthetic-only') });
    expect(await adapter.resolveFolder('Own/ITA/SYNTHETIC_STUDENT', 'SYNTHETIC_APPROVED_ROOT', 'Synthetic Name')).not.toBe('SYNTHETIC_FOREIGN_FOLDER');
    const queries = scoped.requests.filter((r) => r.url.includes('?q=')).map((r) => new URL(r.url, scoped.baseUrl).searchParams.get('q')!);
    expect(queries.every((q) => q.includes(' in parents'))).toBe(true);
  } finally { await scoped.close(); }
});

it('real inbound admin -> durable job -> production HTTP sync keeps Own and Mukter isolated and reuses rows on retry/second document', async () => {
  await ensureDefaultOwners(pool, { mukter: 'SYNTHETIC_ROOT_MUKTER', own: 'SYNTHETIC_ROOT_OWN' });
  const admin = await withTransaction(pool, (client) => findOrCreateContact(client, { waAddress: 'synthetic-admin', waHmacKey: key, fieldKey: key, keyVersion: 1, now }));
  await pool.query("INSERT INTO admin_principals (contact_id,role,created_at) VALUES ($1,'ADMIN',$2)", [admin, now]);
  const storage = new EncryptedFilesystemStorage(root);
  const tokens = new StaticTokenProvider('SYNTHETIC_NOT_A_GOOGLE_TOKEN');
  const ownerSheets = buildOwnerSheets(JSON.stringify({ Own: { spreadsheetId: sheetId, tab }, Mukter: { spreadsheetId: mukterSheetId, tab } }), tokens, `${fake.baseUrl}/v4`);
  const drive = new DriveRestAdapter({ baseUrl: `${fake.baseUrl}/drive/v3`, uploadBaseUrl: fake.baseUrl, tokens }, { retries: 0 });
  const sheets = new SheetsRestAdapter({ baseUrl: `${fake.baseUrl}/v4`, spreadsheetId: 'SYNTHETIC_SOURCE_NEVER_REQUEST', tab, tokens }, { retries: 0 });
  const processor = createDomainJobProcessor({ pool, providers: { ownerSheets, drive, sheets, storage,
    whatsapp: new RecordingWhatsappGateway(), media: new MockMediaProvider(), ocr: new MockDocumentAi('eu'), ai: new MockVertexAi(), scanner: new MockScanner() },
    storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: root, maxFileBytes: 1024, maxPages: 15,
    diskHighWatermark: 99, tempRetentionDays: 7, batchQuietSeconds: 0, reviewDeferSeconds: 600,
    serviceWindowHours: 24, approvedTemplates: [], spreadsheetId: 'SYNTHETIC_SOURCE_NEVER_REQUEST', sheetTabId: tab, now: () => new Date(now) });
  const inboundCtx = { waHmacKey: key, passportHmacKey: key, fieldKey: key, tokenKey: key, keyVersion: 1,
    adminAllowlist: ['synthetic-admin'], sensitiveMediaEnabled: true, reviewDeferSeconds: 600, tempRetentionDays: 7, now };
  let msg = 0;
  const approve = (from: string, caseId: string, owner: string) => handleInboundMessage(pool, inboundCtx, {
    kind: 'message', messageId: `SYNTHETIC_ADMIN_${++msg}`, from, timestamp: now, type: 'text',
    text: `APPROVE ${caseId} ${hmacToken(key, `${caseId}:1`)} ${owner}` });
  async function drain(app: string, document: string): Promise<boolean> {
    const job = (await pool.query("SELECT id FROM jobs WHERE application_id=$1 AND document_id=$2 AND kind='sync'", [app, document])).rows[0] as { id: string };
    return handleDomainJob(pool, { jobId: job.id, applicationId: app, documentId: document, operation: 'sync' }, processor);
  }
  async function document(app: string, category: string): Promise<string> {
    const id = `${app}:${category}`;
    await pool.query(`INSERT INTO documents (id,application_id,category,state,created_at,updated_at) VALUES ($1,$2,$3,'CONFIRMED',$4,$4)`, [id, app, category, now]);
    await storage.put(`drafts/${id}/original.bin`, Buffer.from('SYNTHETIC_BYTES_ONLY'), key);
    await pool.query(`INSERT INTO document_parts (id,document_id,part_code,staging_key,mime_type,scan_status,created_at) VALUES ($1,$2,'SINGLE',$3,'application/pdf','PASSED',$4)`, [`part:${id}`, id, `drafts/${id}/original.bin`, now]);
    await pool.query(`INSERT INTO confirmations (id,application_id,document_id,document_revision,contact_id,token_hmac,status,expires_at,created_at) VALUES ($1,$2,$3,1,$4,$6,'CONFIRMED',$5,$5)`, [`conf:${id}`, app, id, admin, now, hmacToken(key, id)]);
    return id;
  }
  for (const owner of ['Own', 'Mukter']) {
    const app = `SYNTHETIC_CASE_${owner}`;
    const student = `SYNTHETIC_UUID_${owner}`;
    await pool.query(`INSERT INTO students (id,cipher_confirmed_full_name,created_at,updated_at) VALUES ($1,$2,$3,$3)`, [student, encryptField(`Synthetic ${owner}`, key, 1), now]);
    await pool.query(`INSERT INTO applications (id,student_id,current_country,status,last_activity_at,created_at,updated_at) VALUES ($1,$2,'ITA','AWAITING_OWNER_APPROVAL',$3,$3,$3)`, [app, student, now]);
    const passport = await document(app, 'PASSPORT');
    const caseId = `request:${app}`;
    await pool.query(`INSERT INTO owner_assignment_requests (id,application_id,passport_document_id,passport_revision,token_hmac,state,created_at,expires_at) VALUES ($1,$2,$3,1,$4,'PENDING',$5,$5)`, [caseId, app, passport, hmacToken(key, `${caseId}:1`), now]);
    const before = fake.requests.length;
    expect((await approve('synthetic-attacker', caseId, owner)).kind).not.toBe('ADMIN_DECISION');
    expect((await pool.query('SELECT owner_id FROM applications WHERE id=$1', [app])).rows[0]?.owner_id).toBeNull();
    expect(fake.requests.length).toBe(before);
    expect((await approve('synthetic-admin', caseId, owner)).accepted).toBe(true);
    expect((await approve('synthetic-admin', caseId, owner === 'Own' ? 'Mukter' : 'Own')).accepted).toBe(false);
    failSheet = true;
    expect(await drain(app, passport)).toBe(false);
    const binaryCount = [...files.values()].filter((f) => f.size !== undefined).length;
    failSheet = false;
    await pool.query("UPDATE jobs SET next_attempt_at=now() - interval '1 second' WHERE application_id=$1", [app]);
    expect(await drain(app, passport)).toBe(true);
    expect([...files.values()].filter((f) => f.size !== undefined).length).toBe(binaryCount);
    const hsc = await document(app, 'HSC_CERT');
    await pool.query(`INSERT INTO sync_jobs (id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at) VALUES ($1,$2,$3,$4,1,'QUEUED','CONFIRMED',$5,$5)`, [`sync:${hsc}`, app, hsc, `conf:${hsc}`, now]);
    await withTransaction(pool, (client) => enqueueJob(client, { id: `job:${hsc}`, idempotencyKey: `job:${hsc}`, applicationId: app, documentId: hsc, kind: 'sync' }));
    expect(await drain(app, hsc)).toBe(true);
    const receipt = (await pool.query('SELECT * FROM sheet_rows WHERE student_id=$1', [student])).rows[0] as { spreadsheet_id: string; sheet_tab_id: string; row_number: number };
    expect(receipt.spreadsheet_id).toBe(owner === 'Own' ? sheetId : mukterSheetId);
    expect(receipt.sheet_tab_id).toBe(tab);
    expect(receipt.row_number).toBe(2);
    const row = (owner === 'Own' ? rows : mukterRows).get(receipt.row_number)!;
    expect(row[SHEET_HEADERS.indexOf('Student UUID')]).toBe(student);
    expect(row[SHEET_HEADERS.indexOf('Owner')]).toBe(owner);
    expect(row[SHEET_HEADERS.indexOf('Passport URL')]).toBeTruthy();
    expect(row[SHEET_HEADERS.indexOf('HSC Certificate URL')]).toBeTruthy();
    const folder = [...files.values()].find((f) => f.appProperties?.case_key === `${owner}/ITA/${student}`)!;
    const country = files.get(folder.parents[0]!)!;
    expect(country.parents).toEqual([`SYNTHETIC_ROOT_${owner.toUpperCase()}`]);
    expect([...files.values()].filter((f) => f.parents.includes(folder.id) && f.size !== undefined)).toHaveLength(2);
    const requestsBeforeReplay = fake.requests.length;
    expect(await drain(app, hsc)).toBe(false); // completed durable job is not claimable
    expect(fake.requests.length).toBe(requestsBeforeReplay);
  }
  expect(rows.size).toBe(1);
  expect(mukterRows.size).toBe(1);
  expect(fake.requests.some((request) => request.url.includes('SYNTHETIC_SOURCE_NEVER_REQUEST'))).toBe(false);
  expect((await pool.query('SELECT count(*)::int AS n FROM sheet_rows')).rows[0]?.n).toBe(2);
  expect((await pool.query("SELECT count(*)::int AS n FROM sync_jobs WHERE state='SUCCEEDED'")).rows[0]?.n).toBe(4);

});
