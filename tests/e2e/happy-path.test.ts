import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from '../integration/helpers.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { MockDrive, MockExtraction, MockSheets, MockWhatsapp } from '../../src/adapters/providers.mock.js';
import {
  applyFilters, approve, confirmAndSyncDocument, confirmPassport, dispatchOutbox, ingestDocument,
  prepareConfirmation, seedSynthetic, syncPassport, type SimulationContext,
} from '../../src/jobs/simulation.js';
import { getApplication } from '../../src/repositories/records.js';

let pool: Pool;
let ctx: SimulationContext;
let applicationId: string;
let contactId: string;

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'paperoffice-e2e-'));
  const storageKey = randomBytes(32);
  pool = await migratedPool();
  await resetDomainData(pool);
  ctx = {
    pool,
    storage: new EncryptedFilesystemStorage(root),
    storageKey,
    fieldKey: randomBytes(32),
    whatsapp: new MockWhatsapp(),
    drive: new MockDrive(),
    sheets: new MockSheets(),
    extraction: new MockExtraction(),
  };
  const seeded = await seedSynthetic(ctx);
  applicationId = seeded.applicationId;
  contactId = seeded.contactId;
  await applyFilters(ctx, { applicationId });
});

afterAll(async () => {
  await pool.end();
});

describe('synthetic end-to-end document flow', () => {
  it('passes the passport gate silently, then saves each confirmed document on one row', async () => {
    // An early attachment is staged only: no permanent Drive/Sheets effects.
    await ingestDocument(ctx, {
      applicationId, contactId, messageId: 'msg-early', documentId: 'doc-early',
      category: 'HSC_CERT',
    });
    expect(ctx.drive.files.size).toBe(0);
    expect(ctx.sheets.rows.size).toBe(0);

    const passport = await prepareConfirmation(ctx, {
      applicationId, contactId, messageId: 'msg-passport', documentId: 'doc-passport',
      extractionId: 'ext-passport', category: 'PASSPORT',
    });
    expect(passport.fields['nationality']).toBe('BGD');

    expect(await dispatchOutbox(ctx, applicationId)).toBe(0);
    expect(ctx.whatsapp.studentMessages()).toHaveLength(0);

    const gate = await confirmPassport(ctx, { applicationId, contactId, prepared: passport });
    expect(gate.ok).toBe(true);
    expect(gate.requestId).toBeDefined();
    expect(gate.requestToken).toBeDefined();

    const gatedApp = await getApplication(pool, applicationId);
    expect(gatedApp?.status).toBe('AWAITING_OWNER_APPROVAL');
    expect(gatedApp?.locale).toBe('bn');
    expect(ctx.drive.files.size).toBe(0);
    expect(ctx.sheets.rows.size).toBe(0);
    const adminOutbox = await pool.query<{ recipient_role: string }>(
      `SELECT recipient_role FROM outbox WHERE application_id=$1`, [applicationId],
    );
    expect(adminOutbox.rows.map((r) => r.recipient_role)).toContain('ADMIN');
    expect(await dispatchOutbox(ctx, applicationId)).toBe(0);

    // Stale, replayed and duplicate confirmations cannot reopen or sync.
    expect((await confirmPassport(ctx, { applicationId, contactId, prepared: passport })).ok).toBe(false);
    expect(await approve(ctx, {
      applicationId, requestId: gate.requestId!, token: 'wrong-token', ownerCode: 'Mukter',
    })).toBe(false);
    expect((await getApplication(pool, applicationId))?.status).toBe('AWAITING_OWNER_APPROVAL');

    expect(await approve(ctx, {
      applicationId, requestId: gate.requestId!, token: gate.requestToken!, ownerCode: 'Mukter',
    })).toBe(true);
    expect((await getApplication(pool, applicationId))?.status).toBe('PASSPORT_SYNCING');
    expect(await dispatchOutbox(ctx, applicationId)).toBe(0);

    const passportSync = await syncPassport(ctx, {
      applicationId, contactId, passportDocumentId: 'doc-passport',
      confirmationId: passport.confirmationId,
      folderKey: 'Mukter/ITA/student:app-synthetic-1',
    });
    expect(passportSync.rowNumber).toBe(2);
    expect(ctx.drive.folders.size).toBe(1);
    expect(ctx.sheets.rows.size).toBe(1);
    expect((await getApplication(pool, applicationId))?.status).toBe('COLLECTING');

    expect(await dispatchOutbox(ctx, applicationId)).toBe(1);
    const firstMessage = ctx.whatsapp.studentMessages()[0];
    expect(firstMessage?.kind).toBe('CONTACT_QUESTION');
    expect(firstMessage?.text).toContain('মোবাইল');

    const hsc = await confirmAndSyncDocument(ctx, {
      applicationId, contactId, messageId: 'msg-hsc', documentId: 'doc-hsc',
      extractionId: 'ext-hsc', category: 'HSC_CERT',
    });
    expect(hsc.rowNumber).toBe(2);
    expect(ctx.sheets.rows.size).toBe(1);
    expect(ctx.drive.files.size).toBe(2);

    const progress = await pool.query<{ mandatory_saved: string; pending: string }>(
      `SELECT count(*) FILTER (WHERE mandatory=1 AND status='SAVED')::text AS mandatory_saved,
              count(*) FILTER (WHERE status='PENDING')::text AS pending
       FROM requirements WHERE application_id=$1 AND active=1`, [applicationId],
    );
    expect(progress.rows[0]?.mandatory_saved).toBe('2');
    expect(progress.rows[0]?.pending).toBe('0');

    expect(await dispatchOutbox(ctx, applicationId)).toBe(1);
    expect(ctx.whatsapp.studentMessages().map((m) => m.kind)).toContain('MISSING_LIST');

    const duplicateIngest = await ingestDocument(ctx, {
      applicationId, contactId, messageId: 'msg-hsc', documentId: 'doc-hsc-duplicate',
      category: 'HSC_CERT',
    });
    expect(duplicateIngest).toContain('doc-hsc-duplicate');
    const documents = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM documents WHERE application_id=$1', [applicationId],
    );
    expect(documents.rows[0]?.count).toBe('3');
  });

  it('recovers from a process restart without re-sending or duplicating effects', async () => {
    await pool.end();
    pool = await migratedPool();
    ctx.pool = pool;

    const app = await getApplication(pool, applicationId);
    expect(app?.status).toBe('COLLECTING');
    expect(app?.student_id).not.toBeNull();
    expect(await dispatchOutbox(ctx, applicationId)).toBe(0);
    const sent = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM outbox
       WHERE application_id=$1 AND recipient_role='STUDENT' AND state='SENT'`, [applicationId],
    );
    expect(Number(sent.rows[0]?.count)).toBeGreaterThanOrEqual(1);
    expect(ctx.sheets.rows.size).toBe(1);
  });
});
