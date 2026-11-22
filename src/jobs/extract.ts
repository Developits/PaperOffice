import type { Pool } from 'pg';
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

const GATED = ['AWAITING_OWNER_APPROVAL', 'PASSPORT_SYNCING', 'PASSPORT_RECOVERY'];

export async function runExtraction(ctx: ExtractContext, input: ExtractInput): Promise<ExtractOutcome> {
  const app = await ctx.pool.query<{ status: string }>(
    'SELECT status FROM applications WHERE id=$1', [input.applicationId],
  );
  if (!app.rows[0]) return { ok: false, reason: 'APPLICATION_NOT_FOUND' };
  if (GATED.includes(app.rows[0].status)) return { ok: false, reason: 'OWNER_GATE_BLOCKS_OCR' };

  const bytes = await ctx.storage.read(input.stagingKey, ctx.storageKey);
  const mimeType = input.mimeType ?? 'application/pdf';
  const fieldKey = ctx.fieldKey ?? ctx.storageKey;

  let resolvedType = input.documentType;
  let ocrText = '';
  let ocrVersion = 'file-only';
  let pageCount = 1;
  let ocrStagingKey: string | null = null;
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
    const ocr = await ctx.ocr.process(bytes, mimeType);
    ocrText = ocr.fullText;
    ocrVersion = ocr.processorVersion;
    pageCount = ocr.pages.length;

    const revision = (input.previousRevision ?? 0) + 1;
    ocrStagingKey = `drafts/${input.applicationId}/${input.documentId}/${revision}/ocr.json`;
    await ctx.storage.put(ocrStagingKey, Buffer.from(JSON.stringify(ocr), 'utf8'), ctx.storageKey);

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

    const rawExtract = await ctx.ai.extract(ocr, resolvedType);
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
  await withTransaction(ctx.pool, async (client) => {
    const doc = await client.query<{ state: string }>(
      'SELECT state FROM documents WHERE id=$1 FOR UPDATE', [input.documentId],
    );
    if (!doc.rows[0] || !['STAGED', 'VALIDATED', 'RETRYABLE_ERROR', 'NEEDS_CLASSIFICATION'].includes(doc.rows[0].state)) {
      throw Object.assign(new Error('DOCUMENT_NOT_EXTRACTABLE'), { retryable: false });
    }
    await client.query(
      `INSERT INTO extractions
         (id, document_id, revision, schema_version, ocr_version, model_id, ocr_staging_key,
          status, page_count, input_tokens, output_tokens, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'VALIDATED',$8,$9,$10,$11)`,
      [extractionId, input.documentId, revision, schemaVersion,
        ocrVersion, ctx.ai.modelId, ocrStagingKey, pageCount, inputTokens, outputTokens, ctx.now],
    );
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
