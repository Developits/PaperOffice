import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { StagedPortalMediaProvider } from '../../src/adapters/portal-media.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { ensureDefaultOwners } from '../../src/repositories/records.js';
import { handleInboundMessage, type InboundContext } from '../../src/conversation/messages.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';
import { decryptField } from '../../src/security/encryption.js';
import { hmacToken } from '../../src/security/hmac.js';

// End-to-end v3 journey: WhatsApp Q&A -> admin approval -> Magic-Link portal
// uploads -> worker (ingest/extract/sync) -> one Drive folder + one Sheets row.
// Replaces the retired WhatsApp-media pipeline test.

let pool: Pool;
let dir: string;
const key = randomBytes(32);
const now = '2026-12-02T10:00:00.000Z';
const adminWa = '8801700009999';
const studentWa = '8801711111111';
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function ctx(): InboundContext {
  return {
    waHmacKey: key, passportHmacKey: key, fieldKey: key, keyVersion: 1, tokenKey: key,
    adminAllowlist: [adminWa], portalBaseUrl: 'https://upload.example.com', uploadTokenTtlDays: 30, now,
  };
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => {
  await resetDomainData(pool);
  await ensureDefaultOwners(pool, { mukter: 'root-mukter', own: 'root-own' });
  dir = await mkdtemp(join(tmpdir(), 'po-full-v3-'));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('full v3 pipeline (WhatsApp Q&A -> admin -> portal -> worker -> Drive/Sheets)', () => {
  it('onboards by Q&A, approves owner, then syncs two portal uploads to the same Drive folder and Sheets row', async () => {
    let seq = 0;
    const send = (from: string, text: string) => handleInboundMessage(pool, ctx(), {
      kind: 'message', messageId: `e2e:${++seq}`, from, timestamp: now, type: 'text', text,
    });

    for (const answer of ['START', 'PRIVACY_ACK', 'CONSENT_SENSITIVE', 'A12345678', 'Rahim Uddin', 'Bangladesh',
      'Bangladesh', 'BACHELOR', 'rahim@example.com', '+8801711111111', 'Dhaka, Bangladesh',
      'Computer Science', 'Politecnico di Milano', 'Milan']) {
      await send(studentWa, answer);
    }
    const app = (await pool.query<{ id: string; status: string; student_id: string | null }>(
      'SELECT id, status, student_id FROM applications LIMIT 1')).rows[0]!;
    expect(app.status).toBe('AWAITING_OWNER_APPROVAL');
    expect(app.student_id).not.toBeNull();

    // Student stays silent-gated while waiting for the admin.
    const studentOutbox = async () => Number((await pool.query(
      `SELECT count(*) FROM outbox WHERE application_id=$1 AND recipient_role='STUDENT'`, [app.id])).rows[0].count);
    const beforeGate = await studentOutbox();
    await send(studentWa, 'STATUS');
    expect(await studentOutbox()).toBe(beforeGate);

    const req = (await pool.query<{ id: string }>(
      'SELECT id FROM owner_assignment_requests WHERE application_id=$1', [app.id])).rows[0]!;
    expect((await send(adminWa, `APPROVE ${req.id} ${hmacToken(key, `${req.id}:1`)} Own`)).accepted).toBe(true);
    expect((await pool.query('SELECT status, owner_id FROM applications WHERE id=$1', [app.id])).rows[0])
      .toEqual({ status: 'COLLECTING', owner_id: 'owner:own' });

    const linkRow = (await pool.query<{ cipher_minimal_payload: string }>(
      `SELECT cipher_minimal_payload FROM outbox WHERE application_id=$1 AND message_kind='PORTAL_LINK' ORDER BY created_at DESC LIMIT 1`,
      [app.id])).rows[0]!;
    const rawToken = /\/u\/(\S+)/.exec(decryptField(linkRow.cipher_minimal_payload, key))![1]!;

    const storage = new EncryptedFilesystemStorage(dir);
    const config = loadConfig({
      DATABASE_URL: process.env['DATABASE_URL']!, TEMP_STORAGE_ROOT: dir,
      PORTAL_BASE_URL: 'https://upload.example.com', ADMIN_OPERATIONS_TOKEN: 'admin-pass',
    });
    const web = createApp({ config, pool, waHmacKey: key, fieldKey: key, storageKey: key, storage,
      adminAllowlist: [], now: () => now });
    expect((await web.request(`/api/portal/${rawToken}/state`)).status).toBe(200);

    const upload = async (category: string, contentType: string, body: Buffer) => {
      const res = await web.request(`/api/portal/${rawToken}/upload`, {
        method: 'POST',
        headers: { 'content-type': contentType, 'x-category': category, 'x-part-code': 'SINGLE', 'x-filename': `${category}.bin` },
        body,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { documentId: string }).documentId;
    };
    const passportDoc = await upload('PASSPORT', 'application/pdf', syntheticOcrPdf([
      { page: 1, text: 'Full Name: Rahim Uddin' },
      { page: 1, text: 'Passport Number: A12345678' },
      { page: 1, text: 'Nationality: BGD' },
      { page: 1, text: 'Issuing Country: BGD' },
      { page: 1, text: 'Date of Birth: 2000-05-12' },
      { page: 1, text: 'Expiry Date: 2030-05-12' },
    ]));
    const pictureDoc = await upload('OWN_PICTURE', 'image/png', PNG_1X1);

    const drive = new MockDriveAdapter();
    const sheets = new MockSheetsAdapter();
    const processor = createDomainJobProcessor({
      pool, storageKey: key, fieldKey: key, tokenKey: key, tempStorageRoot: dir,
      maxFileBytes: config.MAX_FILE_BYTES, maxPages: config.MAX_PAGES, diskHighWatermark: 99, tempRetentionDays: 7,
      batchQuietSeconds: 0, reviewDeferSeconds: 600, serviceWindowHours: 24, approvedTemplates: [],
      spreadsheetId: 'sheet-e2e', sheetTabId: 'Students', portalBaseUrl: 'https://upload.example.com', uploadTokenTtlDays: 30,
      now: () => new Date(now),
      providers: { whatsapp: new RecordingWhatsappGateway(), media: new StagedPortalMediaProvider(storage, key),
        ocr: new MockDocumentAi('eu'), ai: new MockVertexAi(), drive, sheets, scanner: new MockScanner(), storage },
    });
    for (let round = 0; round < 15; round += 1) {
      const due = await pool.query<{ id: string; application_id: string | null; document_id: string | null; kind: string }>(
        `SELECT id, application_id, document_id, kind FROM jobs WHERE state IN ('QUEUED','RETRY') ORDER BY created_at`);
      if (due.rows.length === 0) break;
      for (const row of due.rows) {
        await handleDomainJob(pool, { jobId: row.id, applicationId: row.application_id, documentId: row.document_id,
          operation: row.kind as 'ingest' | 'extract' | 'sync' | 'dispatch' | 'reconcile' }, processor);
      }
    }

    const docs = (await pool.query<{ id: string; state: string }>(
      'SELECT id, state FROM documents WHERE id = ANY($1) ORDER BY id', [[passportDoc, pictureDoc]])).rows;
    expect(docs.map(d => d.state)).toEqual(['SAVED', 'SAVED']);
    expect(drive.files.size).toBe(2);
    expect([...drive.folders.keys()].some(f => f.startsWith('Own/'))).toBe(true);
    expect(sheets.rows.size).toBe(1);
    expect((await pool.query('SELECT count(*) FROM sheet_rows')).rows[0].count).toBe('1');
  });
});
