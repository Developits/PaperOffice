import type { Pool, PoolClient } from 'pg';
import type { ExecutionOwnership } from './execution.js';
import { randomUUID } from 'node:crypto';
import { statfs } from 'node:fs/promises';
import { reserveStaging, releaseStaging, finalizeStaging, type StagingQuotaLimits } from '../repositories/staging-quota.js';
import type { StagingStorage } from '../adapters/storage.js';
import type { OcrProvider } from '../adapters/document-ai.js';
import type { ExtractionProvider } from '../adapters/vertex-ai.js';
import { parseExtractionEnvelope, type ExtractedField } from '../schemas/extraction.js';
import { schemaSpecFor, validateExtractedSemantics } from '../schemas/documents.js';
import { checkPassportMrz } from '../schemas/mrz.js';
import type { Category } from '../domain/enums.js';
import { classifyDocument } from '../conversation/classification.js';
import { withTransaction } from '../repositories/db.js';
import { encryptField } from '../security/encryption.js';

export interface ExtractContext {
  readonly execution?: ExecutionOwnership;
  readonly authorize?: (client?: PoolClient) => Promise<void>;
  readonly quota?: { root: string; limits: StagingQuotaLimits };
  readonly pool: Pool;
  readonly storage: StagingStorage;
  readonly storageKey: Buffer;
  readonly fieldKey?: Buffer;
  readonly ocr: OcrProvider;
  readonly ai: ExtractionProvider;
  readonly now: string;
}

export interface ExtractInput {
  readonly applicationId: string;
  readonly documentId: string;
  readonly stagingKey: string;
  readonly documentType: string | null;
  readonly mimeType?: string;
  readonly previousRevision?: number;
}

export interface ExtractOutcome {
  readonly ok: boolean;
  readonly reason?: string;
  readonly extractionId?: string;
  readonly documentType?: string;
  readonly needsClassification?: boolean;
  readonly fields?: Readonly<Record<string, ExtractedField>>;
  readonly warnings?: readonly string[];
}

const GATED = ['AWAITING_OWNER_APPROVAL', 'PASSPORT_SYNCING'];

export async function runExtraction(ctx: ExtractContext, input: ExtractInput): Promise<ExtractOutcome> {
  await ctx.execution?.assert();
  const route = await ctx.pool.query<{ status: string; owner_id: string | null; owner_approved_at: string | null; onboarding_version: number; onboarding_step: string | null }>('SELECT status,owner_id,owner_approved_at,onboarding_version,onboarding_step FROM applications WHERE id=$1',[input.applicationId]);
  const r = route.rows[0];
  if (r?.onboarding_version === 3 && (!r.owner_id || !r.owner_approved_at || !['COLLECTING', 'AWAITING_FINAL_CONFIRMATION', 'COMPLETE'].includes(r.status))) {
    return { ok: false, reason: 'OWNER_GATE_BLOCKS_OCR' };
  }
  if (r?.status === 'PASSPORT_RECOVERY' && (input.documentType !== 'PASSPORT' || !r.owner_id || !r.owner_approved_at)) return {ok:false,reason:'OWNER_GATE_BLOCKS_OCR'};
  if (r?.onboarding_version === 2 && r.onboarding_step !== 'READY' && input.documentType !== 'PASSPORT') return { ok:false,reason:'ONBOARDING_NOT_READY' };
  if (!ctx.quota || (input.documentType !== null && schemaSpecFor(input.documentType).fileOnly)) return runExtractionCore(ctx, input);
  const app = await ctx.pool.query<{ status: string }>('SELECT status FROM applications WHERE id=$1', [input.applicationId]);
  if (!app.rows[0]) return { ok: false, reason: 'APPLICATION_NOT_FOUND' };
  if (GATED.includes(app.rows[0].status)) return { ok: false, reason: 'OWNER_GATE_BLOCKS_OCR' };
  const source = await ctx.pool.query<{ contact_id: string }>(`SELECT i.contact_id FROM documents d JOIN inbound_messages i ON i.id=d.source_message_id WHERE d.id=$1 AND d.application_id=$2`, [input.documentId,input.applicationId]);
  if (!source.rows[0]) throw new Error('STAGING_CONTACT_REQUIRED');
  const reservation = await reserveStaging(ctx.pool, ctx.quota.root, ctx.quota.limits, {
    contactId: source.rows[0].contact_id, bytes: 32 * 1024 ** 2 + 28,
    key: `drafts/${input.applicationId}/${input.documentId}/${randomUUID()}/ocr.json`,
  });
  try {
    const result = await runExtractionCore(ctx, input, reservation);
    if (!result.extractionId) await releaseStaging(ctx.pool, reservation.id);
    return result;
  } catch (error) {
    // Release unused derivative disk quota only. Keep the charge if bytes may have been
    // written before a failed/ambiguous finalization; never touch a financial hold.
    if (!await ctx.storage.exists(reservation.key)) await releaseStaging(ctx.pool, reservation.id);
    throw error;
  }
}

async function runExtractionCore(ctx: ExtractContext, input: ExtractInput, reservation?: { id: string; key: string }): Promise<ExtractOutcome> {
  const app = await ctx.pool.query<{ status: string }>(
    'SELECT status FROM applications WHERE id=$1', [input.applicationId],
  );
  if (!app.rows[0]) return { ok: false, reason: 'APPLICATION_NOT_FOUND' };
  if (GATED.includes(app.rows[0].status)) return { ok: false, reason: 'OWNER_GATE_BLOCKS_OCR' };

  await ctx.execution?.assert();
  await ctx.authorize?.();
  const bytes = await ctx.storage.read(input.stagingKey, ctx.storageKey);
  const mimeType = input.mimeType ?? 'application/pdf';
  const fieldKey = ctx.fieldKey ?? ctx.storageKey;

  let resolvedType = input.documentType;
  let ocrText = '';
  let ocrVersion = 'file-only';
  let pageCount = 1;
  let ocrStagingKey: string | null = null;
  let ocrBytes: Buffer | null = null;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;

  const isKnownFileOnly = resolvedType !== null && schemaSpecFor(resolvedType).fileOnly;

  let fields: Record<string, ExtractedField>;
  let warnings: string[];
  let schemaVersion = 'extract:v1';

  if (isKnownFileOnly && resolvedType !== null) {
    fields = {
      document_type: {
        raw: resolvedType,
        value: resolvedType,
        status: 'found',
        page: 1,
        evidence: resolvedType,
      },
    };
    warnings = [];
  } else {
    await ctx.authorize?.();
    const ocr = ctx.execution
      ? await ctx.execution.provider(() => ctx.ocr.process(bytes, mimeType, ctx.authorize))
      : await ctx.ocr.process(bytes, mimeType, ctx.authorize);
    await ctx.authorize?.();
    ocrText = ocr.fullText;
    ocrVersion = ocr.processorVersion;
    pageCount = ocr.pages.length;

    const revision = (input.previousRevision ?? 0) + 1;
    ocrStagingKey = reservation?.key ?? `drafts/${input.applicationId}/${input.documentId}/${revision}/ocr.json`;
    ocrBytes = Buffer.from(JSON.stringify(ocr), 'utf8');
    if (ocrBytes.length > 32 * 1024 ** 2) throw new Error('OCR_STAGING_OVERSIZE');

    // Classify against active checklist if documentType was not supplied yet.
    if (resolvedType === null || resolvedType === 'UNKNOWN') {
      const activeReq = await ctx.pool.query<{ category: string }>(
        `SELECT category FROM requirements WHERE application_id=$1 AND active=1`,
        [input.applicationId],
      );
      const allowed = activeReq.rows.map((r) => r.category as Category);
      const classified = classifyDocument({
        ocrText,
        activeCategories: allowed.length > 0 ? allowed : ['PASSPORT'],
      });
      if (classified.needsStudentSelection) {
        await withTransaction(ctx.pool, async (client) => {
          await ctx.execution?.assert(client);
          await ctx.authorize?.(client);
          await client.query(
            `UPDATE documents SET state='NEEDS_CLASSIFICATION', updated_at=$2 WHERE id=$1`,
            [input.documentId, ctx.now],
          );
        });
        return {
          ok: true,
          documentType: 'UNKNOWN',
          needsClassification: true,
          warnings: ['CLASSIFICATION_REQUIRED'],
        };
      }
      resolvedType = classified.category;
    }

    await ctx.authorize?.();
    const rawExtract = ctx.execution
      ? await ctx.execution.provider(() => ctx.ai.extract(ocr, resolvedType!, ctx.authorize))
      : await ctx.ai.extract(ocr, resolvedType, ctx.authorize);
    await ctx.authorize?.();
    inputTokens = rawExtract.usage?.inputTokens ?? null;
    outputTokens = rawExtract.usage?.outputTokens ?? null;
    const extraction = parseExtractionEnvelope(rawExtract);
    schemaVersion = extraction.schema_version;

    const semantic = validateExtractedSemantics(extraction, ocrText, ctx.now);
    fields = semantic.fields;
    warnings = [...semantic.warnings];

    if (resolvedType === 'PASSPORT') {
      const mrz = fields['mrz_line2'];
      const number = fields['passport_number'];
      if (mrz?.status === 'found' && number?.status === 'found' && typeof mrz.value === 'string') {
        const result = checkPassportMrz(mrz.value, String(number.value));
        if (!result.valid) warnings.push('MRZ_CHECK_DIGIT_OR_VISUAL_MISMATCH');
      } else {
        warnings.push('MRZ_UNAVAILABLE');
      }
    }
  }

  const revision = (input.previousRevision ?? 0) + 1;
  const extractionId = `ext:${input.documentId}:v${revision}`;
  const commit = reservation
    ? (work: Parameters<typeof withTransaction>[1]) => finalizeStaging(ctx.pool, reservation.id, work)
    : (work: Parameters<typeof withTransaction>[1]) => withTransaction(ctx.pool, work);
  await commit(async (client) => {
    await ctx.execution?.assert(client);
    await ctx.authorize?.(client);
    const doc = await client.query<{ state: string }>(
      'SELECT state FROM documents WHERE id=$1 FOR UPDATE', [input.documentId],
    );
    if (!doc.rows[0] || !['STAGED', 'VALIDATED', 'RETRYABLE_ERROR', 'NEEDS_CLASSIFICATION'].includes(doc.rows[0].state)) {
      throw Object.assign(new Error('DOCUMENT_NOT_EXTRACTABLE'), { retryable: false });
    }
    if (ocrBytes && ocrStagingKey) {
      if (ctx.quota) {
        const disk = await statfs(ctx.quota.root, { bigint: true });
        const pending = await client.query<{ bytes: string }>("SELECT COALESCE(sum(reserved_bytes),0)::text AS bytes FROM staging_reservations WHERE state='PENDING'");
        if (disk.bavail * disk.bsize < BigInt(ctx.quota.limits.minFreeBytes) + BigInt(pending.rows[0]!.bytes)) throw new Error('STAGING_DISK_RESERVE');
      }
      await ctx.storage.put(ocrStagingKey, ocrBytes, ctx.storageKey);
    }
    await client.query(
      `INSERT INTO extractions
         (id, document_id, revision, schema_version, ocr_version, model_id, ocr_staging_key,
          status, page_count, input_tokens, output_tokens, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'VALIDATED',$8,$9,$10,$11)`,
      [extractionId, input.documentId, revision, schemaVersion,
        ocrVersion, ctx.ai.modelId, ocrStagingKey, pageCount, inputTokens, outputTokens, ctx.now],
    );
    await client.query('UPDATE extractions SET cipher_warnings=$2 WHERE id=$1', [extractionId, encryptField(JSON.stringify(warnings), fieldKey, 1)]);
    for (const [key, field] of Object.entries(fields)) {
      await client.query(
        `INSERT INTO field_candidates
           (id, extraction_id, field_key, cipher_raw_value, cipher_normalized_value,
            cipher_evidence, source_page, validation_state, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [`cand:${extractionId}:${key}`, extractionId, key,
          encryptField(field.raw ?? '', fieldKey, 1),
          encryptField(field.value === null ? '' : String(field.value), fieldKey, 1),
          field.evidence === null ? null : encryptField(field.evidence, fieldKey, 1),
          field.page, field.status, ctx.now],
      );
    }
    await client.query(
      `UPDATE documents SET category=COALESCE(category, $2), state='AWAITING_CONFIRMATION', updated_at=$3
       WHERE id=$1`,
      [input.documentId, resolvedType, ctx.now],
    );
  });
  return { ok: true, extractionId, documentType: resolvedType ?? 'UNKNOWN', fields, warnings };
}
