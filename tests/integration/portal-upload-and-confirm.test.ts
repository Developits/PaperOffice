import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { StagedPortalMediaProvider } from '../../src/adapters/portal-media.js';
import { MockDocumentAi } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import { MockDriveAdapter, MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';
import { MockScanner } from '../../src/security/scanner.mock.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { ensureDefaultOwners, insertApplication } from '../../src/repositories/records.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { grantSensitiveMediaConsent, PRIVACY_NOTICE_VERSION } from '../../src/conversation/consent.js';
import { issueUploadToken } from '../../src/repositories/portal-tokens.js';
import { withTransaction } from '../../src/repositories/db.js';
import { encryptField } from '../../src/security/encryption.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-12-02T10:00:00.000Z';

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });

describe('v4.0 portal streaming upload, incremental Drive/Sheets sync & consolidated confirmation', () => {
  it('streams uploads, skips OCR for file-only docs, triggers consolidated summary & confirms edits', async () => {
    await resetDomainData(pool);
    await ensureDefaultOwners(pool, { mukter: 'drive-mukter', own: 'drive-own' });
    const dir = await mkdtemp(join(tmpdir(), 'po-portal-int-'));
    try {
      const storage = new EncryptedFilesystemStorage(dir);
      const config = loadConfig({
        DATABASE_URL: process.env['DATABASE_URL']!,
        TEMP_STORAGE_ROOT: dir,
        PORTAL_BASE_URL: 'https://upload.example.com',
        ADMIN_OPERATIONS_TOKEN: 'admin-pass',
      });
      const appId = 'app:portal-1';
      const studentId = 'student:portal-1';
      let rawToken = '';
      let contactId = '';

      await withTransaction(pool, async (client) => {
        contactId = await findOrCreateContact(client, {
          waAddress: '8801700000001', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
        });
        await client.query(
          `INSERT INTO students (id, cipher_confirmed_full_name, created_at, updated_at)
           VALUES ($1, $2, $3, $3)`,
          [studentId, encryptField('Rahim Uddin', key, 1), now],
        );
        await insertApplication(client, { id: appId, contactId, now });
        await client.query(
          `UPDATE applications
           SET student_id=$2, owner_id='owner:own', owner_approved_at=$3, status='COLLECTING',
               onboarding_version=3, onboarding_step='READY', degree='BACHELOR', current_country='BGD',
               visa_type='OUTSIDE_ITALY', privacy_notice_version=$4, privacy_ack_at=$3
           WHERE id=$1`,
          [appId, studentId, now, PRIVACY_NOTICE_VERSION],
        );
        await grantSensitiveMediaConsent(client, { applicationId: appId, contactId, now });
        await client.query(
          `INSERT INTO requirements (id, application_id, category, mandatory, checklist_revision, required_parts_json, status, active)
           VALUES
             ('req:1', $1, 'OWN_PICTURE', 1, 1, '["SINGLE"]'::jsonb, 'MISSING', 1),
             ('req:2', $1, 'CV', 0, 1, '["SINGLE"]'::jsonb, 'MISSING', 1)`,
          [appId],
        );
        const issued = await issueUploadToken(client, {
          applicationId: appId, contactId, tokenKey: key, ttlDays: 30, now,
        });
        rawToken = issued.rawToken;
      });

      const webApp = createApp({
        config,
        pool,
        waHmacKey: key,
        fieldKey: key,
        storageKey: key,
        storage,
        adminAllowlist: [],
        now: () => now,
      });

      const state1 = await webApp.request(`/api/portal/${rawToken}/state`);
      expect(state1.status).toBe(200);
      const body1 = await state1.json() as { counts: { mandatoryDone: number; mandatoryTotal: number; optionalTotal: number } };
      expect(body1.counts.mandatoryTotal).toBe(1);
      expect(body1.counts.mandatoryDone).toBe(0);
      expect(body1.counts.optionalTotal).toBe(1);

      // Stream upload OWN_PICTURE (mandatory, file-only)
      const up1 = await webApp.request(`/api/portal/${rawToken}/upload`, {
        method: 'POST',
        headers: {
          'content-type': 'image/png',
          'x-category': 'OWN_PICTURE',
          'x-part-code': 'SINGLE',
          'x-filename': 'photo.png',
        },
        body: PNG_1X1,
      });
      expect(up1.status).toBe(201);
      const { documentId } = await up1.json() as { documentId: string };

      let ocrCalls = 0;
      const mockOcr = new MockDocumentAi('eu');
      const origProcess = mockOcr.process.bind(mockOcr);
      mockOcr.process = async (...args) => { ocrCalls += 1; return origProcess(...args); };

      const processor = createDomainJobProcessor({
        pool,
        storageKey: key,
        fieldKey: key,
        tokenKey: key,
        tempStorageRoot: dir,
        maxFileBytes: config.MAX_FILE_BYTES,
        maxPages: config.MAX_PAGES,
        diskHighWatermark: 95,
        tempRetentionDays: 7,
        batchQuietSeconds: 10,
        reviewDeferSeconds: 600,
        serviceWindowHours: 24,
        approvedTemplates: [],
        spreadsheetId: 'sheet-1',
        sheetTabId: 'Students',
        portalBaseUrl: 'https://upload.example.com',
        uploadTokenTtlDays: 30,
        providers: {
          whatsapp: new RecordingWhatsappGateway(),
          media: new StagedPortalMediaProvider(storage, key),
          ocr: mockOcr,
          ai: new MockVertexAi(),
          drive: new MockDriveAdapter(),
          sheets: new MockSheetsAdapter(),
          scanner: new MockScanner(),
          storage,
        },
      });

      await processor({ jobId: 'j1', applicationId: appId, documentId, operation: 'ingest', kind: 'ingest' });
      await processor({ jobId: 'j2', applicationId: appId, documentId, operation: 'extract', kind: 'extract' });
      expect(ocrCalls).toBe(0); // file-only skipped OCR

      const syncJob = (await pool.query<{ id: string }>(
        `SELECT id FROM sync_jobs WHERE application_id=$1 AND document_id=$2`,
        [appId, documentId],
      )).rows[0]!;
      await processor({ jobId: `job:${syncJob.id}`, applicationId: appId, documentId, operation: 'sync', kind: 'sync' });

      const state2 = await (await webApp.request(`/api/portal/${rawToken}/state`)).json() as {
        application: { status: string };
        finalReview: { code: string } | null;
      };
      expect(state2.application.status).toBe('AWAITING_FINAL_CONFIRMATION');
      expect(state2.finalReview).not.toBeNull();

      const confirmRes = await webApp.request(`/api/portal/${rawToken}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: state2.finalReview!.code, edits: { desired_city: 'Milan' } }),
      });
      expect(confirmRes.status).toBe(200);

      const finalApp = (await pool.query<{ status: string }>(`SELECT status FROM applications WHERE id=$1`, [appId])).rows[0]!;
      expect(finalApp.status).toBe('COMPLETE');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
