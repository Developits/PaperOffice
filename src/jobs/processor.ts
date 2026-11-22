import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { RuntimeProviders } from '../runtime/providers.js';
import type { JobProcessor } from './dispatcher.js';
import type { Locale } from '../domain/enums.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import { enqueueJob } from '../repositories/ledger.js';
import { enqueueOutboxMessage } from '../repositories/records.js';
import { decryptField } from '../security/encryption.js';
import { diskUsagePercent } from '../security/scanner.js';
import { increment } from '../security/metrics.js';
import { stageMedia } from './media.js';
import { runExtraction } from './extract.js';
import { runSyncJob } from './sync.js';
import { dispatchOutbox } from './outbox.js';
import { runBatchAndDeferralSweep } from './batch.js';
import { t } from '../conversation/i18n.js';

export interface ProcessorDeps {
  readonly pool: Pool;
  readonly providers: RuntimeProviders;
  readonly storageKey: Buffer;
  readonly fieldKey: Buffer;
  readonly tokenKey: Buffer;
  readonly tempStorageRoot: string;
  readonly maxFileBytes: number;
  readonly maxPages: number;
  readonly diskHighWatermark: number;
  readonly tempRetentionDays: number;
  readonly batchQuietSeconds: number;
  readonly reviewDeferSeconds: number;
  readonly serviceWindowHours: number;
  readonly approvedTemplates: readonly string[];
  readonly spreadsheetId: string;
  readonly sheetTabId: string;
  readonly now?: () => Date;
}

export function createDomainJobProcessor(deps: ProcessorDeps): JobProcessor {
  const clock = deps.now ?? (() => new Date());

  const runDispatch = async (): Promise<void> => {
    await dispatchOutbox(deps.pool, deps.providers.whatsapp, {
      fieldKey: deps.fieldKey,
      approvedTemplates: deps.approvedTemplates,
      serviceWindowHours: deps.serviceWindowHours,
      now: clock(),
    });
  };

  return async (job) => {
    const nowDate = clock();
    const nowIso = nowDate.toISOString();

    if (job.kind === 'dispatch') {
      await runDispatch();
      increment('jobs.dispatch.ok');
      return;
    }

    if (job.kind === 'ingest') {
      if (job.applicationId === null || job.documentId === null) return;

      const diskPct = await diskUsagePercent(deps.tempStorageRoot).catch(() => 0);
      if (diskPct >= deps.diskHighWatermark) {
        increment('media.admission_paused');
        throw Object.assign(new Error('DISK_HIGH_WATERMARK'), { code: 'DISK_HIGH_WATERMARK', retryable: true });
      }

      const part = await queryOne<{ cipher_media_id: string | null; mime_type: string | null }>(
        deps.pool,
        `SELECT cipher_media_id, mime_type FROM document_parts WHERE document_id=$1 ORDER BY created_at LIMIT 1`,
        [job.documentId],
      );
      const doc = await queryOne<{ source_message_id: string | null; category: string | null }>(
        deps.pool,
        `SELECT source_message_id, category FROM documents WHERE id=$1`,
        [job.documentId],
      );
      if (!part?.cipher_media_id) return;
      const mediaId = decryptField(part.cipher_media_id, deps.fieldKey);

      const staged = await stageMedia(
        deps.pool,
        deps.providers.storage,
        deps.providers.media,
        deps.storageKey,
        { maxBytes: deps.maxFileBytes, maxPages: deps.maxPages },
        {
          mediaId,
          applicationId: job.applicationId,
          documentId: job.documentId,
          now: nowIso,
          tempRetentionDays: deps.tempRetentionDays,
          ...(part.mime_type !== null ? { hintMimeType: part.mime_type } : {}),
        },
        deps.providers.scanner,
      );

      if (!staged.ok) {
        increment('media.rejected');
        const app = await queryOne<{ status: string; locale: Locale }>(
          deps.pool, 'SELECT status, locale FROM applications WHERE id=$1', [job.applicationId],
        );
        const contact = await queryOne<{ contact_id: string }>(
          deps.pool,
          `SELECT contact_id FROM contact_applications
           WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
          [job.applicationId],
        );
        if (app && contact && !['AWAITING_OWNER_APPROVAL', 'PASSPORT_SYNCING'].includes(app.status)
            && staged.reason !== 'CROSS_APP_DUPLICATE') {
          await withTransaction(deps.pool, (client) => enqueueOutboxMessage(client, {
            id: `outbox:reject:${job.documentId}`,
            idempotencyKey: `reject:${job.documentId}`,
            contactId: contact.contact_id,
            applicationId: job.applicationId,
            messageKind: 'MEDIA_REJECTED',
            payload: t(
              app.locale,
              `Your file could not be accepted (${staged.reason ?? 'INVALID'}). Please send a clear unencrypted PDF, JPEG or PNG (max 15 MB, 15 pages).`,
              `আপনার ফাইলটি গ্রহণ করা যায়নি (${staged.reason ?? 'INVALID'})। অনুগ্রহ করে একটি স্পষ্ট PDF, JPEG বা PNG পাঠান (সর্বোচ্চ ১৫ এমবি, ১৫ পৃষ্ঠা)।`,
            ),
            fieldKey: deps.fieldKey,
            keyVersion: 1,
            now: nowIso,
          }));
          await runDispatch();
        }
        return;
      }

      // Trigger extraction only if passport stage (for passport) or post-gate COLLECTING/COMPLETE.
      const app = await queryOne<{ status: string }>(
        deps.pool, 'SELECT status FROM applications WHERE id=$1', [job.applicationId],
      );
      const canExtractNow = app !== null && (
        app.status === 'COLLECTING'
        || app.status === 'COMPLETE'
        || ((app.status === 'AWAITING_PASSPORT' || app.status === 'PASSPORT_RECOVERY') && doc?.category === 'PASSPORT')
      );
      if (canExtractNow) {
        await withTransaction(deps.pool, (client) => enqueueJob(client, {
          id: `job:extract:${job.documentId}`,
          idempotencyKey: `extract:${job.documentId}:v1`,
          applicationId: job.applicationId,
          documentId: job.documentId,
          kind: 'extract',
        }));
      }
      increment('jobs.ingest.ok');
      return;
    }

    if (job.kind === 'extract') {
      if (job.applicationId === null || job.documentId === null) return;
      const doc = await queryOne<{ category: string | null; revision: number }>(
        deps.pool, 'SELECT category, revision FROM documents WHERE id=$1', [job.documentId],
      );
      const part = await queryOne<{ staging_key: string | null; mime_type: string | null }>(
        deps.pool,
        `SELECT staging_key, mime_type FROM document_parts WHERE document_id=$1 ORDER BY created_at LIMIT 1`,
        [job.documentId],
      );
      if (!doc || !part?.staging_key) return;

      const extracted = await runExtraction({
        pool: deps.pool,
        storage: deps.providers.storage,
        storageKey: deps.storageKey,
        fieldKey: deps.fieldKey,
        ocr: deps.providers.ocr,
        ai: deps.providers.ai,
        now: nowIso,
      }, {
        applicationId: job.applicationId,
        documentId: job.documentId,
        stagingKey: part.staging_key,
        documentType: doc.category,
        ...(part.mime_type !== null ? { mimeType: part.mime_type } : {}),
      });

      if (!extracted.ok) {
        increment('jobs.extract.blocked');
        return;
      }

      if (extracted.needsClassification) {
        const app = await queryOne<{ locale: Locale }>(
          deps.pool, 'SELECT locale FROM applications WHERE id=$1', [job.applicationId],
        );
        const contact = await queryOne<{ contact_id: string }>(
          deps.pool,
          `SELECT contact_id FROM contact_applications
           WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
          [job.applicationId],
        );
        if (app && contact) {
          await withTransaction(deps.pool, (client) => enqueueOutboxMessage(client, {
            id: `outbox:classify:${job.documentId}`,
            idempotencyKey: `classify:${job.documentId}`,
            contactId: contact.contact_id,
            applicationId: job.applicationId,
            messageKind: 'NEEDS_CLASSIFICATION',
            payload: t(
              app.locale,
              'Could not identify this document automatically. Reply TYPE <CATEGORY> (e.g., TYPE HSC_TRANSCRIPT or TYPE FATHER_NID FRONT).',
              'এই নথিটি স্বয়ংক্রিয়ভাবে শনাক্ত করা যায়নি। অনুগ্রহ করে লিখুন: TYPE <CATEGORY> (যেমন: TYPE HSC_TRANSCRIPT বা TYPE FATHER_NID FRONT)।',
            ),
            fieldKey: deps.fieldKey,
            keyVersion: 1,
            now: nowIso,
          }));
        }
      } else {
        await runBatchAndDeferralSweep(deps.pool, {
          fieldKey: deps.fieldKey,
          tokenKey: deps.tokenKey,
          now: nowDate,
          batchQuietSeconds: deps.batchQuietSeconds,
          reviewDeferSeconds: deps.reviewDeferSeconds,
        });
      }
      await runDispatch();
      increment('jobs.extract.ok');
      return;
    }

    if (job.kind === 'sync') {
      if (job.applicationId === null) return;
      const syncRow = await queryOne<{
        id: string; document_id: string | null; confirmation_id: string; target_revision: number;
      }>(
        deps.pool,
        `SELECT id, document_id, confirmation_id, target_revision
         FROM sync_jobs
         WHERE application_id=$1
           AND ($2::text IS NULL OR document_id=$2)
           AND state IN ('QUEUED','RETRY')
         ORDER BY created_at LIMIT 1`,
        [job.applicationId, job.documentId],
      );
      if (!syncRow) return;

      let category = 'CONTACT_FIELDS';
      if (syncRow.document_id !== null) {
        const doc = await queryOne<{ category: string | null }>(
          deps.pool, 'SELECT category FROM documents WHERE id=$1', [syncRow.document_id],
        );
        category = doc?.category ?? 'UNKNOWN';
      }

      const result = await runSyncJob({
        pool: deps.pool,
        storage: deps.providers.storage,
        storageKey: deps.storageKey,
        fieldKey: deps.fieldKey,
        drive: deps.providers.drive,
        sheets: deps.providers.sheets,
        spreadsheetId: deps.spreadsheetId || 'local-sheet',
        sheetTabId: deps.sheetTabId || 'Students',
        now: nowIso,
      }, {
        syncJobId: syncRow.id,
        applicationId: job.applicationId,
        documentId: syncRow.document_id,
        confirmationId: syncRow.confirmation_id,
        category,
        revision: syncRow.target_revision,
      });

      if (!result.ok && result.reason !== 'SHEET_CONFLICT' && result.reason !== 'WRONG_ROW_UUID'
          && result.reason !== 'PRECONDITION_FAILED') {
        throw Object.assign(new Error(result.reason ?? 'SYNC_FAILED'), {
          code: 'SYNC_RETRYABLE', retryable: true,
        });
      }

      // After passport sync completes, release early staged attachments for extraction.
      if (result.ok && category === 'PASSPORT') {
        const stagedDocs = await deps.pool.query<{ id: string }>(
          `SELECT id FROM documents WHERE application_id=$1 AND state='STAGED' ORDER BY queue_sequence NULLS LAST, created_at`,
          [job.applicationId],
        );
        for (const earlyDoc of stagedDocs.rows) {
          await withTransaction(deps.pool, (client) => enqueueJob(client, {
            id: `job:extract:${earlyDoc.id}:${randomUUID().slice(0, 8)}`,
            idempotencyKey: `extract:${earlyDoc.id}:postgate`,
            applicationId: job.applicationId,
            documentId: earlyDoc.id,
            kind: 'extract',
          }));
        }
      }

      await runDispatch();
      increment('jobs.sync.ok');
      return;
    }

    if (job.kind === 'reconcile') {
      await runBatchAndDeferralSweep(deps.pool, {
        fieldKey: deps.fieldKey,
        tokenKey: deps.tokenKey,
        now: nowDate,
        batchQuietSeconds: deps.batchQuietSeconds,
        reviewDeferSeconds: deps.reviewDeferSeconds,
      });
      await runDispatch();
      increment('jobs.reconcile.ok');
    }
  };
}
