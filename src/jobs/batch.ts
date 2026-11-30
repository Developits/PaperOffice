import { documentLabel } from '../domain/sheet-mapping.js';
import type { Pool } from 'pg';
import type { Locale, RequirementStatus } from '../domain/enums.js';
import { decryptField } from '../security/encryption.js';
import { withTransaction, queryOne } from '../repositories/db.js';
import { enqueueOutboxMessage } from '../repositories/records.js';
import { openReviewConfirmation, extractionWarnings } from '../conversation/confirmation.js';
import { buildProgress } from '../conversation/progress.js';
import { formatProgressSummary, formatReviewPreview } from '../conversation/i18n.js';
import { REQUIRED_CONTACT_FIELDS } from '../conversation/contact-fields.js';

export interface BatchSweepConfig {
  readonly fieldKey: Buffer;
  readonly tokenKey: Buffer;
  readonly now: Date;
  readonly batchQuietSeconds: number;
  readonly reviewDeferSeconds: number;
}

export interface BatchSweepOutcome {
  readonly deferred: number;
  readonly activated: number;
  readonly summariesQueued: number;
}

const GATED_STATUSES = ['AWAITING_OWNER_APPROVAL', 'PASSPORT_SYNCING', 'PASSPORT_RECOVERY'];

// 1. Defers open confirmations that have passed their review timeout (invalidating old token).
// 2. Activates the next extracted document in queue_sequence order (at most one open review per contact).
// 3. Emits ONE consolidated missing-list summary when a quiet batch has drained.
export async function runBatchAndDeferralSweep(
  pool: Pool,
  config: BatchSweepConfig,
): Promise<BatchSweepOutcome> {
  const nowIso = config.now.toISOString();
  let deferred = 0;
  let activated = 0;
  let summariesQueued = 0;

  // Step 1: Defer timed-out open reviews without blocking other documents.
  const expiredReviews = await pool.query<{ id: string; document_id: string | null }>(
    `SELECT id, document_id FROM confirmations
     WHERE status='OPEN' AND expires_at <= $1`,
    [config.now],
  );
  for (const row of expiredReviews.rows) {
    await withTransaction(pool, async (client) => {
      const changed = await client.query(
        `UPDATE confirmations SET status='DEFERRED', resolved_at=$2
         WHERE id=$1 AND status='OPEN'`,
        [row.id, nowIso],
      );
      if ((changed.rowCount ?? 0) > 0 && row.document_id !== null) {
        await client.query(
          `UPDATE documents SET state='DEFERRED', deferred_at=$2, updated_at=$2
           WHERE id=$1 AND state='AWAITING_CONFIRMATION'`,
          [row.document_id, nowIso],
        );
        deferred += 1;
      }
    });
  }

  // Step 2: Activate next AWAITING_CONFIRMATION document in queue_sequence order.
  const waitingDocs = await pool.query<{
    document_id: string;
    application_id: string;
    category: string | null;
    revision: number;
    locale: Locale;
    status: string;
    contact_id: string;
    extraction_id: string;
  }>(
    `SELECT DISTINCT ON (d.application_id)
       d.id AS document_id, d.application_id, d.category, d.revision,
       a.locale, a.status, ca.contact_id, e.id AS extraction_id
     FROM documents d
     JOIN applications a ON a.id = d.application_id
     JOIN contact_applications ca ON ca.application_id = a.id AND ca.authorization_state='AUTHORIZED'
     JOIN LATERAL (
       SELECT id FROM extractions WHERE document_id = d.id ORDER BY revision DESC LIMIT 1
     ) e ON true
     WHERE d.state = 'AWAITING_CONFIRMATION'
       AND a.paused = 0
       AND a.status NOT IN ('AWAITING_OWNER_APPROVAL','PASSPORT_SYNCING','ARCHIVED')
       AND (a.status<>'PASSPORT_RECOVERY' OR (d.category='PASSPORT' AND a.owner_id IS NOT NULL AND a.owner_approved_at IS NOT NULL))
       AND (a.onboarding_version<>2 OR a.onboarding_step='READY' OR d.category='PASSPORT')
       AND NOT EXISTS (
         SELECT 1 FROM confirmations c WHERE c.contact_id = ca.contact_id AND c.status = 'OPEN'
       )
       AND NOT EXISTS (
         SELECT 1 FROM confirmations c WHERE c.document_id = d.id AND c.extraction_id = e.id AND c.status = 'OPEN'
       )
     ORDER BY d.application_id, d.queue_sequence NULLS LAST, d.created_at`,
  );

  for (const doc of waitingDocs.rows) {
    // Before passport is saved, only activate PASSPORT review.
    if (doc.status !== 'COLLECTING' && doc.status !== 'COMPLETE' && doc.category !== 'PASSPORT') {
      continue;
    }
    const candidates = await pool.query<{
      field_key: string; cipher_normalized_value: string | null; validation_state: string;
    }>(
      `SELECT field_key, cipher_normalized_value, validation_state
       FROM field_candidates WHERE extraction_id=$1`,
      [doc.extraction_id],
    );
    const snapshot: Record<string, unknown> = {};
    for (const cand of candidates.rows) {
      if (cand.validation_state === 'not_found') {
        snapshot[cand.field_key] = null;
      } else if (cand.cipher_normalized_value !== null) {
        snapshot[cand.field_key] = decryptField(cand.cipher_normalized_value, config.fieldKey);
      }
    }
    const review = await openReviewConfirmation(pool, {
      applicationId: doc.application_id,
      documentId: doc.document_id,
      extractionId: doc.extraction_id,
      contactId: doc.contact_id,
      revision: doc.revision,
      snapshot,
      tokenKey: config.tokenKey,
      fieldKey: config.fieldKey,
      now: nowIso,
      ttlSeconds: config.reviewDeferSeconds,
    });
    const shortCode = review.token.slice(0, 8).toUpperCase();
    const replyLocale: Locale = doc.category === 'PASSPORT' && doc.status !== 'COLLECTING' ? 'en' : doc.locale;
    const text = formatReviewPreview(replyLocale, doc.category ?? 'UNKNOWN', shortCode, review.preview, await extractionWarnings(pool, doc.extraction_id, config.fieldKey));
    await withTransaction(pool, async (client) => {
      await enqueueOutboxMessage(client, {
        id: `outbox:review:${review.id}`,
        idempotencyKey: `review:${review.id}`,
        contactId: doc.contact_id,
        applicationId: doc.application_id,
        messageKind: 'REVIEW_PREVIEW',
        payload: text,
        fieldKey: config.fieldKey,
        keyVersion: 1,
        now: nowIso,
      });
    });
    activated += 1;
  }

  // Step 3: Batch drain consolidated missing-list summary after quiet period.
  const quietCutoff = new Date(config.now.getTime() - config.batchQuietSeconds * 1000);
  const candidates = await pool.query<{
    id: string; locale: Locale; status: string; batch_generation: number; contact_id: string;
  }>(
    `SELECT a.id, a.locale, a.status, a.batch_generation, ca.contact_id
     FROM applications a
     JOIN contact_applications ca ON ca.application_id = a.id AND ca.authorization_state='AUTHORIZED'
     WHERE a.status IN ('COLLECTING','COMPLETE') AND a.paused = 0
       AND a.batch_generation > a.last_summary_generation
       AND a.last_media_at IS NOT NULL AND a.last_media_at <= $1
       AND NOT EXISTS (
         SELECT 1 FROM documents d
         WHERE d.application_id = a.id
           AND d.state IN ('RECEIVED','STAGED','VALIDATED','EXTRACTING','AWAITING_CONFIRMATION','CONFIRMED','SYNCING')
       )
       AND NOT EXISTS (
         SELECT 1 FROM sync_jobs sj
         WHERE sj.application_id = a.id AND sj.state IN ('QUEUED','RUNNING','RETRY')
       )`,
    [quietCutoff],
  );

  for (const app of candidates.rows) {
    if (GATED_STATUSES.includes(app.status)) continue;
    const summaryText = await buildLocalizedStatusSummary(pool, app.id, app.locale);
    await withTransaction(pool, async (client) => {
      const enqueued = await enqueueOutboxMessage(client, {
        id: `outbox:batch:${app.id}:${app.batch_generation}`,
        idempotencyKey: `batch:${app.id}:${app.batch_generation}`,
        contactId: app.contact_id,
        applicationId: app.id,
        messageKind: 'MISSING_LIST',
        expectedBatchGeneration: app.batch_generation,
        payload: summaryText,
        fieldKey: config.fieldKey,
        keyVersion: 1,
        now: nowIso,
      });
      await client.query(
        `UPDATE applications SET last_summary_generation=$2, updated_at=$3
         WHERE id=$1 AND batch_generation=$2`,
        [app.id, app.batch_generation, nowIso],
      );
      if (enqueued) summariesQueued += 1;
    });
  }

  return { deferred, activated, summariesQueued };
}

export async function buildLocalizedStatusSummary(
  pool: Pool,
  applicationId: string,
  locale: Locale,
): Promise<string> {
  const reqRows = await pool.query<{
    category: string; mandatory: number; status: RequirementStatus; required_parts_json: string[];
  }>(
    `SELECT category, mandatory, status,required_parts_json FROM requirements
     WHERE application_id=$1 AND active=1 ORDER BY mandatory DESC, category`,
    [applicationId],
  );
  const conflictsRow = await queryOne<{ count: string }>(
    pool,
    `SELECT count(*)::text AS count FROM student_fields
     WHERE application_id=$1 AND state='CONFLICT'`,
    [applicationId],
  );
  const deferredRow = await queryOne<{ count: string }>(
    pool,
    `SELECT count(*)::text AS count FROM documents
     WHERE application_id=$1 AND state IN ('DEFERRED','STAFF_REVIEW','NEEDS_REUPLOAD')`,
    [applicationId],
  );
  const savedContacts = await pool.query<{ field_key: string }>(
    `SELECT field_key FROM student_fields
     WHERE application_id=$1 AND field_key = ANY($2::text[]) AND state IN ('CONFIRMED','SYNC_PENDING','SYNCED')`,
    [applicationId, [...REQUIRED_CONTACT_FIELDS]],
  );
  const haveContacts = new Set(savedContacts.rows.map((r) => r.field_key));
  const missingContacts = REQUIRED_CONTACT_FIELDS.filter((k) => !haveContacts.has(k));

  const progress = buildProgress(
    reqRows.rows.map((r) => ({ category: r.category, mandatory: r.mandatory === 1, status: r.status })),
    Number(conflictsRow?.count ?? 0),
  );
  const label = (r: {category:string;required_parts_json:string[]}) => {
    if (!['PARENTS_TRC','SPONSOR_DOCUMENTS'].includes(r.category)) return documentLabel(r.category);
    const parts=r.required_parts_json ?? [];
    return `${documentLabel(r.category)} (${parts.some(p=>p.startsWith('STAFF_')) ? (locale==='bn' ? 'কর্মীদের পর্যালোচনা প্রয়োজন' : 'staff review required') : parts.join(', ')})`;
  };
  return formatProgressSummary(locale, progress, {
    missingMandatory: reqRows.rows
      .filter((r) => r.mandatory === 1 && r.status !== 'SAVED' && r.status !== 'PARTIAL')
      .map(label),
    partialCategories: reqRows.rows
      .filter((r) => r.status === 'PARTIAL')
      .map(label),
    missingOptional: reqRows.rows
      .filter((r) => r.mandatory === 0 && r.status !== 'SAVED')
      .map(label),
    deferredCount: Number(deferredRow?.count ?? 0),
    missingContacts,
  });
}
