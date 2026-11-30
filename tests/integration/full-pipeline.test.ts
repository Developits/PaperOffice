import { mkdtemp, readFile } from 'node:fs/promises';
import { VertexAiRest } from '../../src/adapters/vertex-ai-rest.js';
import { FinancialGuard } from '../../src/security/financial-guard.js';
import { syntheticQuote } from '../helpers/financial.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptField } from '../../src/security/encryption.js';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockMediaProvider } from '../../src/adapters/media.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { ensureDefaultOwners, getApplication } from '../../src/repositories/records.js';
import { handleInboundMessage, type InboundContext } from '../../src/conversation/messages.js';
import type { NormalizedMessage } from '../../src/conversation/webhook.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';
import { runBatchAndDeferralSweep } from '../../src/jobs/batch.js';
import { runRetentionSweep } from '../../src/jobs/retention.js';
import { changeApplicationFilters } from '../../src/conversation/fields.js';
import type { RuntimeProviders } from '../../src/runtime/providers.js';

let pool: Pool;
let providers: RuntimeProviders;
let whatsapp: RecordingWhatsappGateway;
let media: MockMediaProvider;
let drive: MockDriveAdapter;
let sheets: MockSheetsAdapter;
let tempRoot: string;

const key = randomBytes(32);
const baseTime = new Date('2026-11-21T10:00:00.000Z');
const adminWa = '8801700009999';
const studentWa = '8801700001111';

function inboundCtx(now = baseTime.toISOString()): InboundContext {
  return {
    waHmacKey: key,
    passportHmacKey: key,
    fieldKey: key,
    keyVersion: 1,
    tokenKey: key,
    adminAllowlist: [adminWa],
    sensitiveMediaEnabled: true,
    reviewDeferSeconds: 600,
    tempRetentionDays: 7,
    now,
  };
}

function textMsg(id: string, from: string, text: string): NormalizedMessage {
  return { kind: 'message', messageId: id, from, timestamp: baseTime.toISOString(), type: 'text', text };
}

function docMsg(id: string, from: string, mediaId: string): NormalizedMessage {
  return {
    kind: 'message', messageId: id, from, timestamp: baseTime.toISOString(),
    type: 'document', mediaId, mimeType: 'application/pdf', filename: `${mediaId}.pdf`,
  };
}

async function drainQueuedJobs(now = baseTime): Promise<number> {
  const processor = createDomainJobProcessor({
    pool,
    providers,
    storageKey: key,
    fieldKey: key,
    tokenKey: key,
    tempStorageRoot: tempRoot,
    maxFileBytes: 15_728_640,
    maxPages: 15,
    diskHighWatermark: 99,
    tempRetentionDays: 7,
    batchQuietSeconds: 0,
    reviewDeferSeconds: 600,
    serviceWindowHours: 24,
    approvedTemplates: ['STATUS', 'MISSING_LIST', 'OWNER_ASSIGNMENT', 'REMINDER'],
    spreadsheetId: 'sheet-live-test',
    sheetTabId: 'Students',
    now: () => now,
  });

  let processed = 0;
  for (let round = 0; round < 15; round += 1) {
    const due = await pool.query<{
      id: string; application_id: string | null; document_id: string | null; kind: string;
    }>(`SELECT id, application_id, document_id, kind FROM jobs WHERE state IN ('QUEUED','RETRY') ORDER BY created_at`);
    if (due.rows.length === 0) break;
    for (const row of due.rows) {
      const ok = await handleDomainJob(pool, {
        jobId: row.id,
        applicationId: row.application_id,
        documentId: row.document_id,
        operation: row.kind as 'ingest' | 'extract' | 'sync' | 'dispatch' | 'reconcile',
      }, processor);
      if (ok) processed += 1;
    }
  }
  return processed;
}

beforeAll(async () => {
  pool = await migratedPool();
});
afterAll(async () => { await pool.end(); });

beforeEach(async () => {
  await resetDomainData(pool);
  await ensureDefaultOwners(pool, { mukter: 'root-mukter', own: 'root-own' });
  tempRoot = await mkdtemp(join(tmpdir(), 'paperoffice-full-'));
  whatsapp = new RecordingWhatsappGateway();
  media = new MockMediaProvider();
  drive = new MockDriveAdapter();
  sheets = new MockSheetsAdapter();
  providers = {
    whatsapp,
    media,
    ocr: new MockDocumentAi('eu'),
    ai: new MockVertexAi(),
    drive,
    sheets,
    scanner: new MockScanner(),
    storage: new EncryptedFilesystemStorage(tempRoot),
  };
});

describe('full wired runtime pipeline (webhook -> worker -> admin -> sync -> batch)', () => {
  it('runs complete onboarding, passport gate, admin approval, contact fields and multi-doc same-row sync', async () => {
    const ctx = inboundCtx();

    // 1. Onboarding filters: Master + Italy + Family -> 16 mandatory + 5 optional
    const start = await handleInboundMessage(pool, ctx, textMsg('m1', studentWa, 'START'));
    expect(start.kind).toBe('PRIVACY_NOTICE');
    const appId = start.applicationId!;
    await handleInboundMessage(pool, ctx, textMsg('m2', studentWa, 'PRIVACY_ACK'));
    await handleInboundMessage(pool, ctx, textMsg('m2-consent', studentWa, 'CONSENT_SENSITIVE'));
    expect((await pool.query('SELECT count(*) FROM requirements WHERE application_id=$1',[appId])).rows[0].count).toBe('0');
    let journeySequence=0;
    const answer=async (value:string,command?:string) => {
      const id=`journey-v2-${++journeySequence}`;
      await handleInboundMessage(pool,ctx,textMsg(id,studentWa,value));
      if(command) {
        const row=(await pool.query('SELECT cipher_minimal_payload FROM outbox WHERE id=$1',[`outbox:${id}`])).rows[0];
        const prompt=decryptField(row.cipher_minimal_payload,key);
        const token=new RegExp(`${command} ([A-Za-z0-9_-]+)`).exec(prompt)?.[1];
        expect(token).toBeDefined();
        await handleInboundMessage(pool,ctx,textMsg(`${id}-confirm`,studentWa,`${command} ${token}`));
      }
    };

    // 2. Passport media arrives -> ingest -> extract -> review preview opened
    media.assets.set('media-passport', {
      mimeType: 'application/pdf',
      bytes: syntheticOcrPdf([
        { page: 1, text: 'Full Name: Example Student' },
        { page: 1, text: 'Passport Number: A0098765' },
        { page: 1, text: 'Nationality: BGD' },
        { page: 1, text: 'Issuing Country: BGD' },
        { page: 1, text: 'Date of Birth: 2000-05-12' },
        { page: 1, text: 'Expiry Date: 2030-05-12' },
      ]),
    });
    const staged = await handleInboundMessage(pool, ctx, docMsg('m6', studentWa, 'media-passport'));
    expect(staged.kind).toBe('MEDIA_STAGED');
    await drainQueuedJobs();

    // Extract opened a review confirmation and sent masked preview in English
    const reviewMsg = whatsapp.sent.find((m) => m.kind === 'REVIEW_PREVIEW');
    expect(reviewMsg).toBeDefined();
    expect(reviewMsg?.text).toContain('MRZ_UNAVAILABLE');
    expect(reviewMsg?.text).not.toContain('A0098765');
    expect(reviewMsg?.text).toContain('••••8765');
    const codeMatch = /CONFIRM (\S+)/.exec(reviewMsg!.text);
    expect(codeMatch?.[1]).toBeDefined();

    // 3. Edit full name -> fresh code -> Confirm passport -> silent owner gate + admin outbox
    const editRes = await handleInboundMessage(
      pool, ctx, textMsg('m7', studentWa, `EDIT ${codeMatch![1]} full_name=Confirmed Student`),
    );
    expect(editRes.kind).toBe('REVIEW_EDITED');
    await drainQueuedJobs();
    const editedMsg = whatsapp.sent.filter((m) => m.kind === 'REVIEW_PREVIEW').at(-1)!;
    expect(editedMsg.text).toContain('MRZ_UNAVAILABLE');
    const editedCode = /CONFIRM (\S+)/.exec(editedMsg.text)![1]!;
    expect(editedCode).not.toBe(codeMatch![1]);

    const confirmed = await handleInboundMessage(pool, ctx, textMsg('m8', studentWa, `CONFIRM ${editedCode}`));
    expect(confirmed.kind).toBe('REVIEW_CONFIRMED');
    await drainQueuedJobs();

    const gatedApp = await getApplication(pool, appId);
    expect(gatedApp?.status).toBe('AWAITING_OWNER_APPROVAL');
    expect(gatedApp?.locale).toBe('bn');
    expect(drive.files.size).toBe(0);
    expect(sheets.rows.size).toBe(0);

    // 4. Student sends STATUS and an early HSC doc while gated -> ZERO student replies, doc staged only
    const studentSentBeforeGate = whatsapp.sent.filter((m) => m.recipientRole === 'STUDENT').length;
    await handleInboundMessage(pool, ctx, textMsg('m9', studentWa, 'STATUS'));
    media.assets.set('media-hsc', {
      mimeType: 'application/pdf',
      bytes: syntheticOcrPdf([
        { page: 1, text: 'HSC Certificate' },
        { page: 1, text: 'Institution: Dhaka Board' },
        { page: 1, text: 'GPA: 5.00' },
        { page: 1, text: 'Grading Scale: 5.00' },
        { page: 1, text: 'Passing Year: 2021' },
      ]),
    });
    await handleInboundMessage(pool, ctx, docMsg('m10', studentWa, 'media-hsc'));
    await drainQueuedJobs();
    expect(whatsapp.sent.filter((m) => m.recipientRole === 'STUDENT').length).toBe(studentSentBeforeGate);

    // 5. Admin approves Mukter -> passport syncs -> switches to COLLECTING -> Bangla contact prompt + early HSC auto-extracted!
    const adminMsg = whatsapp.sent.find((m) => m.recipientRole === 'ADMIN' && m.kind === 'OWNER_ASSIGNMENT');
    expect(adminMsg).toBeDefined();
    const approveCmd = /APPROVE (\S+) (\S+) Mukter/.exec(adminMsg!.text);
    expect(approveCmd).not.toBeNull();

    const adminDecision = await handleInboundMessage(
      pool, ctx, textMsg('m11', adminWa, `APPROVE ${approveCmd![1]} ${approveCmd![2]} Mukter`),
    );
    expect(adminDecision.accepted).toBe(true);
    await drainQueuedJobs();
    expect(drive.files.size).toBe(0);
    await answer('Italy','CONFIRM_RESIDENCE');
    await answer('MASTER','CONFIRM_DEGREE');
    await drainQueuedJobs();
    expect((await pool.query(`SELECT count(*) FROM extractions e JOIN documents d ON d.id=e.document_id WHERE d.application_id=$1 AND d.category='HSC_CERT'`,[appId])).rows[0].count).toBe('0');
    expect((await getApplication(pool, appId))?.status).toBe('COLLECTING');
    expect(drive.files.size).toBe(1);
    expect(sheets.rows.size).toBe(1);
    expect(sheets.rows.get(2)?.get('Full Name')).toBe('Confirmed Student');
    expect(whatsapp.sent.some((m) => m.kind === 'CONTACT_QUESTION' && m.text.includes('STUDENT, FAMILY, WORK'))).toBe(true);
    await answer('FAMILY','CONFIRM_VISA');
    await answer('EMAIL student@example.invalid','CONFIRM_DETAILS');
    await answer('MOBILE +8800000000000','CONFIRM_DETAILS');
    await answer('ADDRESS Dhanmondi, Dhaka','CONFIRM_DETAILS');
    await answer('PROGRAM Engineering; Economics','CONFIRM_DETAILS');
    await answer('UNIVERSITY Not decided','CONFIRM_DETAILS');
    await answer('CITY Rome; Milan','CONFIRM_DETAILS');
    await answer('PARENTS BOTH','CONFIRM_DETAILS');
    await drainQueuedJobs();

    expect(sheets.rows.size).toBe(1);
    expect(sheets.rows.get(2)?.get('Mobile Number')).toBe('+8800000000000');
    expect(sheets.rows.get(2)?.get('Email')).toBe('student@example.invalid');
    expect(sheets.rows.get(2)?.get('Present Address')).toBe('Dhanmondi, Dhaka');

    // 7. Early HSC was automatically extracted after passport synced -> confirm it -> SAME ROW 2 + Drive file 2!
    const hscReview = whatsapp.sent.filter((m) => m.kind === 'REVIEW_PREVIEW' && m.text.includes('12th Grade Certificate')).at(-1);
    expect(hscReview).toBeDefined();
    const hscCode = /CONFIRM (\S+)/.exec(hscReview!.text)![1]!;
    await handleInboundMessage(pool, ctx, textMsg('m15', studentWa, `CONFIRM ${hscCode}`));
    await drainQueuedJobs();

    expect(sheets.rows.size).toBe(1);
    expect(drive.files.size).toBe(2);
    expect(sheets.rows.get(2)?.get('HSC GPA')).toBe('5');
    expect(sheets.rows.get(2)?.get('HSC Certificate URL')).toContain('https://drive.google.com/file/d/');

    // 8. Quiet-period batch drain emits ONE consolidated Bangla missing list
    const batch = await runBatchAndDeferralSweep(pool, {
      fieldKey: key,
      tokenKey: key,
      now: new Date(baseTime.getTime() + 20_000),
      batchQuietSeconds: 10,
      reviewDeferSeconds: 600,
    });
    expect(batch.summariesQueued).toBe(1);

    // 9. Changing filters (e.g. to OUTSIDE_ITALY) revises checklist while keeping PASSPORT & HSC_CERT SAVED
    const revised = await changeApplicationFilters(pool, {
      applicationId: appId,
      degree: 'MASTER',
      visaType: 'OUTSIDE_ITALY',
      country: 'BGD',
      now: baseTime.toISOString(),
    });
    expect(revised.checklistRevision).toBe(2);
    const savedAfterRev = await pool.query<{ category: string }>(
      `SELECT category FROM requirements WHERE application_id=$1 AND active=1 AND status='SAVED' ORDER BY category`,
      [appId],
    );
    expect(savedAfterRev.rows.map((r) => r.category)).toEqual(['HSC_CERT', 'PASSPORT']);
    expect((await pool.query(`SELECT category FROM requirements WHERE application_id=$1 AND active=1 AND mandatory=1`,[appId])).rows.map(r=>r.category)).not.toContain('APPLICANT_VISA');
  });

  it('keeps missing passport review editable after an invalid confirmation, without creating owner or sync records', async () => {
    const ctx = inboundCtx();
    const send = (id: string, text: string) => handleInboundMessage(pool, ctx, textMsg(id, studentWa, text));
    const start = await send('missing-start', 'START');
    for (const command of ['PRIVACY_ACK', 'CONSENT_SENSITIVE', 'MASTER', 'YES', 'FAMILY']) await send(`missing-${command}`, command);
    const fixture = await readFile('tests/fixtures/synthetic-all-missing-vertex.json', 'utf8');
    const scope = 'https://synthetic.invalid/v1/projects/synthetic/locations/eu/publishers/google/models/gemini-3.1-flash-lite:generateContent';
    let transmissions = 0;
    providers = { ...providers, ai: new VertexAiRest({ baseUrl: 'https://synthetic.invalid', projectId: 'synthetic', location: 'eu', modelId: 'gemini-3.1-flash-lite', maxOutputTokens: 4096,
      tokens: { getToken: async () => 'SYNTHETIC_OFFLINE_TOKEN' }, financialGuard: new FinancialGuard(pool, [{ ...syntheticQuote(scope, 1), maxOutputTokens: 4096 }]),
    }, { retries: 0, fetchImpl: async () => { transmissions++; return new Response(fixture); },
      captureResponse: async response => { await providers.storage.put('evidence/synthetic-all-missing-vertex.json', Buffer.from(JSON.stringify(response)), key); },
    }) };
    media.assets.set('missing-passport', { mimeType: 'application/pdf', bytes: syntheticOcrPdf([{ page: 1, text: 'No identity facts' }]) });
    await handleInboundMessage(pool, ctx, docMsg('missing-media', studentWa, 'missing-passport'));
    await drainQueuedJobs();
    const review = (await pool.query("SELECT id,token_hmac FROM confirmations WHERE application_id=$1 AND status='OPEN'", [start.applicationId])).rows[0];
    expect(review).toBeDefined();
    expect((await providers.storage.listKeys()).some(p => p === 'evidence/synthetic-all-missing-vertex.json')).toBe(true);
    expect(transmissions).toBe(1);
    const captured = JSON.parse((await providers.storage.read('evidence/synthetic-all-missing-vertex.json', key)).toString());
    expect(captured.body).toBe(fixture);
    const preview = whatsapp.sent.find(m => m.kind === 'REVIEW_PREVIEW');
    expect(preview?.text).toContain('EXPLICIT_SYNTHETIC_ALL_MISSING_NOT_A_PROVIDER_CAPTURE');
    expect(drive.files.size).toBe(0);
    expect(sheets.rows.size).toBe(0);
    const confirmation = await send('missing-confirm', `CONFIRM ${review.token_hmac}`);
    expect(confirmation.kind).not.toBe('REVIEW_CONFIRMED');
    expect((await pool.query('SELECT status FROM confirmations WHERE id=$1', [review.id])).rows[0].status).toBe('OPEN');
    expect((await pool.query('SELECT count(*)::int AS n FROM owner_assignment_requests')).rows[0].n).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM sync_jobs')).rows[0].n).toBe(0);
    const edited = await send('missing-edit', `EDIT ${review.token_hmac} full_name=Synthetic Corrected;passport_number=DEMO0003;nationality=ZZZ;issuing_country=BGD`);
    expect(edited.kind).toBe('REVIEW_EDITED');
    const invalid = (await pool.query("SELECT token_hmac FROM confirmations WHERE application_id=$1 AND status='OPEN'", [start.applicationId])).rows[0];
    expect((await send('invalid-nationality', `CONFIRM ${invalid.token_hmac}`)).kind).toBe('POLICY_BLOCKED');
    expect((await send('correct-nationality', `EDIT ${invalid.token_hmac} nationality=BGD`)).kind).toBe('REVIEW_EDITED');
    const fresh = (await pool.query("SELECT token_hmac FROM confirmations WHERE application_id=$1 AND status='OPEN'", [start.applicationId])).rows[0];
    expect(fresh.token_hmac).not.toBe(review.token_hmac);
    expect((await send('missing-stale', `CONFIRM ${review.token_hmac}`)).kind).not.toBe('REVIEW_CONFIRMED');
    expect((await send('missing-corrected-confirm', `CONFIRM ${fresh.token_hmac}`)).kind).toBe('REVIEW_CONFIRMED');
    expect((await getApplication(pool, start.applicationId!))?.status).toBe('AWAITING_OWNER_APPROVAL');
  });

  it('routes duplicate passport from a second phone number to silent staff review and reissues expired admin tokens', async () => {
    const ctx = inboundCtx();

    // First student confirms passport P0001234
    const s1 = await handleInboundMessage(pool, ctx, textMsg('d1', '8801700002221', 'START'));
    await handleInboundMessage(pool, ctx, textMsg('d2', '8801700002221', 'PRIVACY_ACK'));
    await handleInboundMessage(pool, ctx, textMsg('d2-consent', '8801700002221', 'CONSENT_SENSITIVE'));
    await handleInboundMessage(pool, ctx, textMsg('d3', '8801700002221', 'BACHELOR'));
    await handleInboundMessage(pool, ctx, textMsg('d4', '8801700002221', 'NO'));
    await handleInboundMessage(pool, ctx, textMsg('d5', '8801700002221', 'BGD'));
    media.assets.set('pp-1', {
      mimeType: 'application/pdf',
      bytes: syntheticOcrPdf([
        { page: 1, text: 'Full Name: First Student' },
        { page: 1, text: 'Passport Number: 00012345' },
        { page: 1, text: 'Nationality: BGD' },
        { page: 1, text: 'Issuing Country: BGD' },
      ]),
    });
    await handleInboundMessage(pool, ctx, docMsg('d6', '8801700002221', 'pp-1'));
    await drainQueuedJobs();
    const code1 = /CONFIRM (\S+)/.exec(whatsapp.sent.at(-1)!.text)![1]!;
    await handleInboundMessage(pool, ctx, textMsg('d7', '8801700002221', `CONFIRM ${code1}`));
    await drainQueuedJobs();
    expect((await getApplication(pool, s1.applicationId!))?.status).toBe('AWAITING_OWNER_APPROVAL');

    // Second phone number tries the SAME passport (different case, preserved leading zeros) -> silent pause!
    const s2 = await handleInboundMessage(pool, ctx, textMsg('d8', '8801700002222', 'START'));
    await handleInboundMessage(pool, ctx, textMsg('d9', '8801700002222', 'PRIVACY_ACK'));
    await handleInboundMessage(pool, ctx, textMsg('d9-consent', '8801700002222', 'CONSENT_SENSITIVE'));
    await handleInboundMessage(pool, ctx, textMsg('d10', '8801700002222', 'BACHELOR'));
    await handleInboundMessage(pool, ctx, textMsg('d11', '8801700002222', 'NO'));
    await handleInboundMessage(pool, ctx, textMsg('d12', '8801700002222', 'BGD'));
    media.assets.set('pp-2', {
      mimeType: 'application/pdf',
      bytes: syntheticOcrPdf([
        { page: 1, text: 'Full Name: Imposter Name' },
        { page: 1, text: 'Passport Number: 00012345' },
        { page: 1, text: 'Nationality: BGD' },
        { page: 1, text: 'Issuing Country: BGD' },
      ]),
    });
    await handleInboundMessage(pool, ctx, docMsg('d13', '8801700002222', 'pp-2'));
    await drainQueuedJobs();
    const code2 = /CONFIRM (\S+)/.exec(whatsapp.sent.at(-1)!.text)![1]!;
    await handleInboundMessage(pool, ctx, textMsg('d14', '8801700002222', `CONFIRM ${code2}`));

    const s2Row = await pool.query<{ paused: number; paused_reason: string | null }>(
      'SELECT paused, paused_reason FROM applications WHERE id=$1', [s2.applicationId],
    );
    expect(s2Row.rows[0]).toEqual({ paused: 1, paused_reason: 'DUPLICATE_PASSPORT_REVIEW' });

    // Expired PENDING admin request on s1 reissues fresh request without releasing gate!
    const future = new Date(baseTime.getTime() + 10 * 86_400_000);
    const sweep = await runRetentionSweep(pool, providers.storage, {
      now: future,
      tempRetentionDays: 30,
      postSyncRetentionHours: 24,
      orphanBufferDays: 14,
      tokenKey: key,
      fieldKey: key,
    });
    expect(sweep.reissuedAdminRequests).toBe(1);
    expect((await getApplication(pool, s1.applicationId!))?.status).toBe('AWAITING_OWNER_APPROVAL');
    const pendingReqs = await pool.query<{ state: string; passport_revision: number }>(
      `SELECT state, passport_revision FROM owner_assignment_requests WHERE application_id=$1 ORDER BY passport_revision`,
      [s1.applicationId],
    );
    expect(pendingReqs.rows).toEqual([
      { state: 'EXPIRED', passport_revision: 1 },
      { state: 'PENDING', passport_revision: 2 },
    ]);
  });
});
