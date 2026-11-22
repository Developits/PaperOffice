import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { buildChecklist } from '../domain/checklist.js';
import { encryptField, decryptField } from '../security/encryption.js';
import { hmacToken } from '../security/hmac.js';
import { reduce } from '../conversation/reducer.js';
import { MockDrive, MockExtraction, MockSheets, MockWhatsapp } from '../adapters/providers.mock.js';
import { EncryptedFilesystemStorage } from '../adapters/storage.encrypted.js';
import {
  approveAssignment, confirmPassportAndGate, createConfirmation, createExtraction, getApplication,
  insertApplication, insertContact, insertInboundDocument, insertRequirements, markPassportSynced,
  reserveSheetRow, resolveConfirmation, withTx,
} from '../repositories/records.js';

export interface SimulationContext {
  pool: Pool;
  readonly storage: EncryptedFilesystemStorage;
  readonly storageKey: Buffer;
  readonly fieldKey: Buffer;
  readonly whatsapp: MockWhatsapp;
  readonly drive: MockDrive;
  readonly sheets: MockSheets;
  readonly extraction: MockExtraction;
}

export interface SeedResult {
  readonly applicationId: string;
  readonly contactId: string;
  readonly adminContactId: string;
}

const NOW = '2026-11-18T00:00:00.000Z';

export async function seedSynthetic(ctx: SimulationContext): Promise<SeedResult> {
  const applicationId = 'app-synthetic-1';
  const contactId = 'contact-student-1';
  const adminContactId = 'contact-admin-1';
  const { storageKey, fieldKey } = ctx;
  await withTx(ctx.pool, async (client) => {
    for (const [id, code, root] of [
      ['owner:mukter', 'Mukter', 'root-mukter'],
      ['owner:own', 'Own', 'root-own'],
    ] as const) {
      await client.query(
        `INSERT INTO owners (id, code, display_name, drive_root_id) VALUES ($1,$2,$2,$3)`,
        [id, code, root],
      );
    }
    await insertContact(client, {
      id: contactId, waAddress: 'wa-student-synthetic', waHmacKey: storageKey, fieldKey,
      keyVersion: 1, now: NOW,
    });
    await insertContact(client, {
      id: adminContactId, waAddress: 'wa-admin-synthetic', waHmacKey: storageKey, fieldKey,
      keyVersion: 1, now: NOW,
    });
    await client.query(
      `INSERT INTO admin_principals (contact_id, role, created_at) VALUES ($1,'ADMIN',$2)`,
      [adminContactId, NOW],
    );
    await insertApplication(client, { id: applicationId, contactId, now: NOW });
    const checklist = buildChecklist({ degree: 'MASTER', visaType: 'ITALY_FAMILY' }, 1);
    if (checklist.status !== 'READY') throw new Error('CHECKLIST_NOT_READY');
    await insertRequirements(client, applicationId, checklist.rules);
  });
  return { applicationId, contactId, adminContactId };
}

export async function applyFilters(
  ctx: SimulationContext,
  input: { readonly applicationId: string },
): Promise<void> {
  await withTx(ctx.pool, async (client) => {
    const app = await getApplication(client, input.applicationId);
    if (!app) return;
    const reduced = reduce(
      {
        applicationId: app.id, status: 'ONBOARDING' as const, revision: app.revision,
        degree: null, visaType: null, currentCountry: null, confirmedNationality: null,
        locale: 'en', paused: false, pausedReason: null, remindersOptIn: true,
        ownerId: null, ownerApprovedAt: null, openConfirmationId: null, lastActivityAt: NOW,
      },
      { type: 'FILTERS_SET', at: NOW, degree: 'MASTER', visaType: 'ITALY_FAMILY', country: 'ITA' },
    );
    await client.query(
      `UPDATE applications SET degree='MASTER', visa_type='ITALY_FAMILY', current_country='ITA',
         status=$2, revision=revision+1, updated_at=$3
       WHERE id=$1 AND revision=$4`,
      [input.applicationId, reduced.state.status, NOW, app.revision],
    );
  });
}

export interface IngestInput {
  readonly applicationId: string;
  readonly contactId: string;
  readonly messageId: string;
  readonly documentId: string;
  readonly category: string | null;
  readonly content?: Buffer;
}

export async function ingestDocument(ctx: SimulationContext, input: IngestInput): Promise<string> {
  const bytes = input.content ?? Buffer.from('synthetic-document-bytes');
  const stagingKey = `drafts/${input.applicationId}/${input.documentId}/1/original.pdf`;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await ctx.storage.put(stagingKey, bytes, ctx.storageKey);
  await withTx(ctx.pool, (client) => insertInboundDocument(client, {
    messageId: input.messageId,
    contactId: input.contactId,
    applicationId: input.applicationId,
    documentId: input.documentId,
    documentPartId: `part:${input.documentId}`,
    category: input.category,
    stagingKey,
    byteSize: bytes.length,
    sha256,
    mimeType: 'application/pdf',
    now: NOW,
  }));
  return stagingKey;
}

export interface PreparedConfirmation {
  readonly confirmationId: string;
  readonly documentId: string;
  readonly token: string;
  readonly fields: Record<string, string>;
}

export async function prepareConfirmation(
  ctx: SimulationContext,
  input: IngestInput & { readonly extractionId: string },
): Promise<PreparedConfirmation> {
  await ingestDocument(ctx, input);
  const fields = ctx.extraction.extract(input.category ?? 'UNKNOWN').fields;
  const confirmationId = `conf:${input.documentId}`;
  await withTx(ctx.pool, async (client) => {
    await createExtraction(client, {
      id: input.extractionId, documentId: input.documentId, revision: 1,
      schemaVersion: ctx.extraction.extract(input.category ?? 'UNKNOWN').schemaVersion,
      modelId: 'gemini-flash-mock', now: NOW,
    });
    await createConfirmation(client, {
      id: confirmationId, applicationId: input.applicationId, documentId: input.documentId,
      extractionId: input.extractionId, revision: 1, contactId: input.contactId,
      tokenKey: ctx.storageKey, now: NOW,
    });
  });
  return {
    confirmationId,
    documentId: input.documentId,
    token: hmacToken(ctx.storageKey, `${confirmationId}:${input.documentId}:1`),
    fields,
  };
}

export interface GateOutcome {
  readonly ok: boolean;
  readonly requestId?: string;
  readonly requestToken?: string;
}

export async function confirmPassport(
  ctx: SimulationContext,
  input: { readonly applicationId: string; readonly contactId: string; readonly prepared: PreparedConfirmation },
): Promise<GateOutcome> {
  const tokenKey = ctx.storageKey;
  const { fields } = input.prepared;
  return withTx(ctx.pool, async (client) => {
    const resolved = await resolveConfirmation(client, {
      confirmationId: input.prepared.confirmationId,
      tokenKey,
      contactId: input.contactId,
      documentId: input.prepared.documentId,
      revision: 1,
      snapshot: encryptField(JSON.stringify(fields), ctx.fieldKey, 1),
      now: NOW,
    });
    if (!resolved) return { ok: false };

    const app = await getApplication(client, input.applicationId);
    if (!app) return { ok: false };
    const reduced = reduce(
      {
        applicationId: app.id, status: 'AWAITING_PASSPORT' as const, revision: app.revision,
        degree: 'MASTER', visaType: 'ITALY_FAMILY', currentCountry: 'ITA',
        confirmedNationality: null, locale: 'en', paused: false, pausedReason: null,
        remindersOptIn: true, ownerId: null, ownerApprovedAt: null,
        openConfirmationId: input.prepared.confirmationId, lastActivityAt: NOW,
      },
      {
        type: 'PASSPORT_CONFIRMED', at: NOW, documentId: input.prepared.documentId,
        nationality: fields['nationality'] ?? null, passportMasked: fields['masked'] ?? '••••',
      },
    );
    const gate = await confirmPassportAndGate(client, {
      applicationId: input.applicationId,
      expectedRevision: app.revision,
      contactId: input.contactId,
      documentId: input.prepared.documentId,
      extractionId: `ext:${input.prepared.documentId}`,
      passportRevision: 1,
      passportNumber: fields['passport_number'] ?? '',
      issuingCountry: fields['issuing_country'] ?? '',
      fullName: fields['full_name'] ?? '',
      nationality: fields['nationality'] ?? '',
      locale: reduced.state.locale,
      passportHmacKey: ctx.storageKey,
      fieldKey: ctx.fieldKey,
      keyVersion: 1,
      adminContactId: 'contact-admin-1',
      tokenKey,
      now: NOW,
      expiresAt: '2026-11-25T00:00:00.000Z',
    });
    if (!gate.ok) return { ok: false };
    const requestId = gate.requestId!;
    return {
      ok: true,
      requestId,
      requestToken: hmacToken(tokenKey, `${requestId}:1`),
    };
  });
}

export async function approve(
  ctx: SimulationContext,
  input: { readonly applicationId: string; readonly requestId: string; readonly token: string; readonly ownerCode: 'Mukter' | 'Own' },
): Promise<boolean> {
  const ownerId = input.ownerCode === 'Mukter' ? 'owner:mukter' : 'owner:own';
  return withTx(ctx.pool, async (client) => {
    const app = await getApplication(client, input.applicationId);
    if (!app) return false;
    return approveAssignment(client, {
      requestId: input.requestId,
      token: input.token,
      adminContactId: 'contact-admin-1',
      ownerId,
      expectedRevision: app.revision,
      now: NOW,
    });
  });
}

export interface SyncOutcome {
  readonly rowNumber?: number;
  readonly folderId?: string;
}

export async function syncPassport(
  ctx: SimulationContext,
  input: { readonly applicationId: string; readonly contactId: string; readonly passportDocumentId: string; readonly confirmationId: string; readonly folderKey: string },
): Promise<SyncOutcome> {
  return withTx(ctx.pool, async (client) => {
    const app = await getApplication(client, input.applicationId);
    if (!app || app.status !== 'PASSPORT_SYNCING' || !app.owner_id) return {};

    const folderId = ctx.drive.createFolder(input.folderKey);
    const fileId = ctx.drive.upload(input.folderKey, 'Example Student - PASSPORT.pdf');
    await client.query(
      `INSERT INTO drive_folders
         (id, folder_key, owner_id, country_code, student_id, parent_drive_id, drive_id, state, updated_at)
       VALUES ($1,$2,$3,'ITA',$4,$5,$6,'CREATED',$7)`,
      [`folder:${input.applicationId}`, input.folderKey, app.owner_id, app.student_id,
        'root-synthetic', folderId, NOW],
    );
    await client.query(
      `UPDATE document_parts SET drive_file_id=$2
       WHERE document_id=$1 AND part_code='SINGLE'`,
      [input.passportDocumentId, fileId],
    );

    const rowNumber = await reserveSheetRow(client, {
      studentId: app.student_id!, spreadsheetId: 'sheet-synthetic', tabId: 'Students',
      revision: 1, now: NOW,
    });
    ctx.sheets.update(rowNumber, {
      'Student UUID': app.student_id!,
      'Passport URL': `drive://${fileId}`,
      'Owner': input.folderKey.split('/')[0] ?? '',
    });

    await client.query(
      `INSERT INTO sync_jobs
         (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
       VALUES ($1,$2,$3,$4,1,'SUCCEEDED','SHEET_VERIFIED',$5,$5)
       ON CONFLICT (confirmation_id) DO NOTHING`,
      [`sync:${input.passportDocumentId}`, input.applicationId, input.passportDocumentId,
        input.confirmationId, NOW],
    );
    await markSaved(client, input.applicationId, input.passportDocumentId, 'PASSPORT', NOW);
    await markPassportSynced(client, {
      applicationId: input.applicationId, contactId: input.contactId,
      locale: app.locale, fieldKey: ctx.fieldKey, now: NOW,
    });
    return { rowNumber, folderId };
  });
}

async function markSaved(
  client: PoolClient, applicationId: string, documentId: string, category: string, now: string,
): Promise<void> {
  await client.query(
    `UPDATE documents SET state='SAVED', saved_at=$2, updated_at=$2 WHERE id=$1`,
    [documentId, now],
  );
  await client.query(
    `UPDATE requirements SET status='SAVED'
     WHERE application_id=$1 AND category=$2 AND active=1`,
    [applicationId, category],
  );
}

export async function confirmAndSyncDocument(
  ctx: SimulationContext,
  input: IngestInput & { readonly extractionId: string },
): Promise<SyncOutcome> {
  const prepared = await prepareConfirmation(ctx, input);
  const app = await getApplication(ctx.pool, input.applicationId);
  if (!app) return {};
  const resolved = await withTx(ctx.pool, (client) => resolveConfirmation(client, {
    confirmationId: prepared.confirmationId,
    tokenKey: ctx.storageKey,
    contactId: input.contactId,
    documentId: input.documentId,
    revision: 1,
    snapshot: encryptField(JSON.stringify(prepared.fields), ctx.fieldKey, 1),
    now: NOW,
  }));
  if (!resolved) return {};

  return withTx(ctx.pool, async (client) => {
    const folder = await client.query<{ folder_key: string }>(
      'SELECT folder_key FROM drive_folders WHERE folder_key LIKE $1 LIMIT 1', [`${'%'}`],
    );
    const folderKey = folder.rows[0]?.folder_key ?? `Mukter/ITA/${app.student_id}`;
    const fileId = ctx.drive.upload(folderKey, `Example Student - ${input.category}.pdf`);
    const row = await client.query<{ row_number: number }>(
      'SELECT row_number FROM sheet_rows WHERE student_id=$1', [app.student_id],
    );
    const rowNumber = row.rows[0]?.row_number;
    if (rowNumber === undefined) return {};
    ctx.sheets.update(rowNumber, { [`${input.category} URL`]: `drive://${fileId}` });

    await client.query(
      `UPDATE document_parts SET drive_file_id=$2 WHERE document_id=$1 AND part_code='SINGLE'`,
      [input.documentId, fileId],
    );
    await client.query(
      `INSERT INTO sync_jobs
         (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
       VALUES ($1,$2,$3,$4,1,'SUCCEEDED','SHEET_VERIFIED',$5,$5)
       ON CONFLICT (confirmation_id) DO NOTHING`,
      [`sync:${input.documentId}`, input.applicationId, input.documentId,
        prepared.confirmationId, NOW],
    );
    await markSaved(client, input.applicationId, input.documentId, input.category!, NOW);

    const generation = app.batch_generation + 1;
    await client.query(
      `UPDATE applications SET batch_generation=$2, last_summary_generation=$2, updated_at=$3
       WHERE id=$1`,
      [input.applicationId, generation, NOW],
    );
    await client.query(
      `INSERT INTO outbox
         (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
          expected_batch_generation, cipher_minimal_payload, state, created_at, updated_at)
       VALUES ($1,$2,$3,$4,'MISSING_LIST','STUDENT',$5,$6,'QUEUED',$7,$7)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [`outbox:batch:${input.applicationId}:${generation}`,
        `batch:${input.applicationId}:${generation}`, input.contactId, input.applicationId,
        generation, encryptField('Missing list summary', ctx.fieldKey, 1), NOW],
    );
    return { rowNumber };
  });
}

// Gate recheck at dispatch time, including previously queued student items.
export async function dispatchOutbox(ctx: SimulationContext, applicationId: string): Promise<number> {
  const queued = await ctx.pool.query<{
    id: string; contact_id: string; message_kind: string; cipher_minimal_payload: string;
  }>(
    `SELECT id, contact_id, message_kind, cipher_minimal_payload FROM outbox
     WHERE application_id=$1 AND recipient_role='STUDENT' AND state='QUEUED' ORDER BY created_at, id`,
    [applicationId],
  );
  let sent = 0;
  for (const row of queued.rows) {
    const app = await getApplication(ctx.pool, applicationId);
    if (!app || ['AWAITING_OWNER_APPROVAL', 'PASSPORT_SYNCING', 'PASSPORT_RECOVERY'].includes(app.status)) {
      await ctx.pool.query(
        `UPDATE outbox SET state='CANCELLED', updated_at=$2 WHERE id=$1`, [row.id, NOW],
      );
      continue;
    }
    const text = decryptField(row.cipher_minimal_payload, ctx.fieldKey);
    ctx.whatsapp.send({
      recipientRole: 'STUDENT', contactId: row.contact_id, kind: row.message_kind, text,
    });
    await ctx.pool.query(
      `UPDATE outbox SET state='SENT', provider_message_id=$2, updated_at=$3 WHERE id=$1`,
      [row.id, `wa-mock:${row.id}`, NOW],
    );
    sent += 1;
  }
  return sent;
}
