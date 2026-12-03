import { messagingOnlyDisabled } from '../runtime/disabled.js';
import { pilotRecipientAllowed } from '../security/live-pilot.js';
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
import { defaultStagingQuotas, type StagingQuotaLimits } from '../repositories/staging-quota.js';
import { runExtraction } from './extract.js';
import { runSyncJob } from './sync.js';
import { dispatchOutbox } from './outbox.js';
import { runBatchAndDeferralSweep } from './batch.js';
import { t } from '../conversation/i18n.js';
import { maybeTriggerFinalConfirmation } from '../conversation/final-confirmation.js';
import { mergeConfirmedFields } from '../conversation/fields.js';
import { notifyPortalUpdate } from '../runtime/portal-events.js';
import { hmacToken } from '../security/hmac.js';
import { hasValidSensitiveMediaConsent, privacyAcknowledged, sensitiveIntakeAllowed } from '../conversation/consent.js';

export interface ProcessorDeps {
  readonly stagingQuotas?: StagingQuotaLimits;
  readonly liveMessagingOnly?: boolean;
  readonly livePilotWaAllowlist?: string;
  readonly scanConcurrency?: number;
  readonly ocrConcurrency?: number;
  readonly pool: Pool;
  readonly sensitiveMediaEnabled?: boolean;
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
  readonly portalBaseUrl?: string;
  readonly uploadTokenTtlDays?: number;
  readonly now?: () => Date;
}

function createSemaphore(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  const max = Math.max(1, limit);
  let active = 0;
  const queue: Array<() => void> = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= max) {
      await new Promise<void>((resolve) => { queue.push(resolve); });
    }
    active += 1;
    try {
      return await work();
    } finally {
      active -= 1;
      queue.shift()?.();
    }
  };
}

export function createDomainJobProcessor(deps: ProcessorDeps): JobProcessor {
  const clock = deps.now ?? (() => new Date());
  const withScanSlot = createSemaphore(deps.scanConcurrency ?? 1);
  const withOcrSlot = createSemaphore(deps.ocrConcurrency ?? 3);

  const runDispatch = async (): Promise<void> => {
    await dispatchOutbox(deps.pool, deps.providers.whatsapp, {
      livePilotWaAllowlist: deps.livePilotWaAllowlist ?? '',
      fieldKey: deps.fieldKey,
      approvedTemplates: deps.approvedTemplates,
      serviceWindowHours: deps.serviceWindowHours,
      now: clock(),
    });
  };

  return async (job) => {
    // Allow only messaging; applies to recovered/prequeued and unknown future jobs.
    // Nonretryable failure keeps the ledger honest instead of reporting fake success.
    if (deps.liveMessagingOnly && job.kind !== 'dispatch') throw messagingOnlyDisabled();
    const nowDate = clock();
    const nowIso = nowDate.toISOString();

    if (job.kind === 'dispatch') {
      await runDispatch();
      increment('jobs.dispatch.ok');
      return;
    }

    // Re-read the originating contact's consent at execution time. A queued job
    // is not permission to download or decrypt a document after withdrawal.
    if (job.kind === 'ingest' || job.kind === 'extract') {
      if (job.applicationId === null || job.documentId === null) return;
      const source = await queryOne<{ contact_id: string; cipher_wa_address: string | null }>(deps.pool,
        `SELECT i.contact_id, c.cipher_wa_address FROM documents d
         JOIN inbound_messages i ON i.id=d.source_message_id
         JOIN contacts c ON c.id=i.contact_id
         WHERE d.id=$1 AND d.application_id=$2 AND i.application_id=$2`,
        [job.documentId, job.applicationId]);
      if (deps.livePilotWaAllowlist) {
        let address = '';
        try { address = source?.cipher_wa_address ? decryptField(source.cipher_wa_address, deps.fieldKey) : ''; } catch { /* fail closed */ }
        if (!pilotRecipientAllowed(deps.livePilotWaAllowlist, address)) {
          increment('jobs.live_pilot.blocked');
          return;
        }
      }
      if (source === null || !sensitiveIntakeAllowed({
        featureEnabled: deps.sensitiveMediaEnabled ?? true,
        privacyAcked: await privacyAcknowledged(deps.pool, job.applicationId),
        consentValid: await hasValidSensitiveMediaConsent(deps.pool, {
          applicationId: job.applicationId, contactId: source.contact_id,
        }),
      })) return;
    }

    if (job.kind === 'ingest') {
      if (job.applicationId === null || job.documentId === null) return;

      const diskPct = await diskUsagePercent(deps.tempStorageRoot).catch(() => { throw new Error('STAGING_DISK_UNAVAILABLE'); });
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

      const staged = await withScanSlot(() => stageMedia(
        deps.pool,
        deps.providers.storage,
        deps.providers.media,
        deps.storageKey,
        { maxBytes: deps.maxFileBytes, maxPages: deps.maxPages },
        {
          mediaId,
          applicationId: job.applicationId!,
          documentId: job.documentId!,
          now: nowIso,
          tempRetentionDays: deps.tempRetentionDays,
          ...(part.mime_type !== null ? { hintMimeType: part.mime_type } : {}),
        },
        deps.providers.scanner,
        { root: deps.tempStorageRoot, limits: deps.stagingQuotas ?? defaultStagingQuotas },
      ));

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
      const app = await queryOne<{ status: string; onboarding_version: number; onboarding_step: string | null }>(
        deps.pool, 'SELECT status,onboarding_version,onboarding_step FROM applications WHERE id=$1', [job.applicationId],
      );
      const canExtractNow = app !== null && (
        (app.status === 'COLLECTING' && (app.onboarding_version !== 2 || app.onboarding_step === 'READY'))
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

      const extracted = await withOcrSlot(() => runExtraction({
        ...(job.execution ? { execution: job.execution } : {}),
        authorize: async (client) => {
          await job.execution?.assert(client);
          const db = client ?? deps.pool;
          const current = await db.query<{ contact_id: string; state: string; revision: number; status: string; privacy_ack_at: Date | null; onboarding_version: number; onboarding_step: string | null }>(
            `SELECT i.contact_id,d.state,d.revision,a.status,a.privacy_ack_at,a.onboarding_version,a.onboarding_step
             FROM documents d JOIN applications a ON a.id=d.application_id
             JOIN inbound_messages i ON i.id=d.source_message_id AND i.application_id=a.id
             WHERE d.id=$1 AND a.id=$2${client ? ' FOR UPDATE OF d,a' : ''}`, [job.documentId, job.applicationId]);
          const row = current.rows[0];
          const consent = row ? await db.query<{ state: string }>(
            `SELECT state FROM consent_records WHERE application_id=$1 AND contact_id=$2
             AND purpose='SENSITIVE_MEDIA'${client ? ' FOR SHARE' : ''}`, [job.applicationId, row.contact_id]) : null;
          if (!row || !row.privacy_ack_at || !consent?.rows.some((r) => r.state === 'GRANTED')
              || row.revision !== doc.revision || !['STAGED','VALIDATED','RETRYABLE_ERROR','NEEDS_CLASSIFICATION'].includes(row.state)
              || !['COLLECTING','AWAITING_FINAL_CONFIRMATION','COMPLETE','AWAITING_PASSPORT','PASSPORT_RECOVERY'].includes(row.status)
              || (['AWAITING_PASSPORT','PASSPORT_RECOVERY'].includes(row.status) && doc.category !== 'PASSPORT')
              || (row.onboarding_version === 2 && row.onboarding_step !== 'READY' && doc.category !== 'PASSPORT')) {
            throw Object.assign(new Error('EXTRACTION_AUTHORIZATION_REVOKED'), { code: 'EXTRACTION_AUTHORIZATION_REVOKED', retryable: false });
          }
        },
        pool: deps.pool,
        storage: deps.providers.storage,
        storageKey: deps.storageKey,
        fieldKey: deps.fieldKey,
        quota: { root: deps.tempStorageRoot, limits: deps.stagingQuotas ?? defaultStagingQuotas },
        ocr: deps.providers.ocr,
        ai: deps.providers.ai,
        now: nowIso,
      }, {
        applicationId: job.applicationId!,
        documentId: job.documentId!,
        stagingKey: part.staging_key!,
        documentType: doc.category,
        ...(part.mime_type !== null ? { mimeType: part.mime_type } : {}),
      }));

      await job.execution?.assert();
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
        const appRow = await queryOne<{ onboarding_version: number }>(
          deps.pool, 'SELECT onboarding_version FROM applications WHERE id=$1', [job.applicationId],
        );
        if (appRow?.onboarding_version === 3 && job.applicationId && job.documentId) {
          const contact = await queryOne<{ contact_id: string }>(
            deps.pool,
            `SELECT contact_id FROM contact_applications
             WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
            [job.applicationId],
          );
          if (contact) {
            const flatFields: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(extracted.fields ?? {})) {
              if (v && v.value !== null && v.value !== undefined) flatFields[k] = v.value;
            }
            const confId = `autosync:${job.documentId}:${doc.revision}`;
            await withTransaction(deps.pool, async (client) => {
              await client.query(
                `INSERT INTO confirmations
                   (id, application_id, document_id, extraction_id, document_revision, contact_id,
                    token_hmac, status, expires_at, created_at, resolved_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'CONFIRMED',$8,$8,$8)
                 ON CONFLICT (id) DO NOTHING`,
                [confId, job.applicationId, job.documentId, extracted.extractionId ?? null, doc.revision,
                  contact.contact_id, hmacToken(deps.tokenKey, confId), nowIso],
              );
              await mergeConfirmedFields(client, {
                applicationId: job.applicationId!,
                documentId: job.documentId!,
                confirmationId: confId,
                values: flatFields,
                fieldKey: deps.fieldKey,
                keyVersion: 1,
                now: nowIso,
              });
              await client.query(
                `UPDATE documents SET state='CONFIRMED', confirmed_at=$2, updated_at=$2 WHERE id=$1`,
                [job.documentId, nowIso],
              );
              const syncId = `sync:${confId}`;
              await client.query(
                `INSERT INTO sync_jobs
                   (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
                 VALUES ($1,$2,$3,$4,$5,'QUEUED','CONFIRMED',$6,$6)
                 ON CONFLICT (confirmation_id) DO NOTHING`,
                [syncId, job.applicationId, job.documentId, confId, doc.revision, nowIso],
              );
              await enqueueJob(client, {
                id: `job:${syncId}`,
                idempotencyKey: `sync:${syncId}`,
                applicationId: job.applicationId!,
                documentId: job.documentId!,
                kind: 'sync',
              });
            });
            await notifyPortalUpdate(deps.pool, job.applicationId);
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
        ...(deps.providers.ownerSheets ? { ownerSheets: deps.providers.ownerSheets } : {}),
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
      const collectionReady = await queryOne<{ onboarding_version: number; onboarding_step: string | null }>(deps.pool,'SELECT onboarding_version,onboarding_step FROM applications WHERE id=$1',[job.applicationId]);
      if (result.ok && category === 'PASSPORT' && (collectionReady?.onboarding_version !== 2 || collectionReady.onboarding_step === 'READY')) {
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

      if (job.applicationId !== null) {
        await notifyPortalUpdate(deps.pool, job.applicationId);
        if (job.documentId !== null) {
          await maybeTriggerFinalConfirmation(deps.pool, {
            fieldKey: deps.fieldKey,
            keyVersion: 1,
            tokenKey: deps.tokenKey,
            portalBaseUrl: deps.portalBaseUrl ?? 'http://localhost:5173',
            ...(deps.uploadTokenTtlDays !== undefined ? { uploadTokenTtlDays: deps.uploadTokenTtlDays } : {}),
            now: nowIso,
          }, job.applicationId);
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
