import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { DocumentAiRest } from '../adapters/document-ai-rest.js';
import { loadServiceAccountProvider } from '../adapters/google-auth.js';
import type { RetryOptions } from '../adapters/http.js';
import { FinancialGuard } from '../security/financial-guard.js';

// One owner approval, not a session identifier. Never rotate to replenish money.
export const OCR_VERIFICATION_RUN_ID = '6e6146ce-1d2b-4cf9-9567-202611270001';
export const OCR_VERIFICATION_APPROVAL = 'OWNER_2026_11_27_EUR1_TOTAL_SYNTHETIC_OCR_ONLY';
export const OCR_VERIFICATION_SCOPE = 'https://europe-west2-documentai.googleapis.com/v1/projects/clever-rite-515818-b7/locations/europe-west2/processors/6b43766029d02cb3:process';

// Fixed, locally generated single-page PDF. No external references or student input.
export function syntheticOcrPdf(): Buffer {
  const text = 'BT /F1 24 Tf 48 740 Td (PAPEROFFICE SYNTHETIC OCR) Tj 0 -40 Td (Verification only - no personal data.) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

export async function buildSyntheticOcrVerification(config: { pool: Pool; keyPath: string; quotes: unknown }, options: Pick<RetryOptions, 'fetchImpl'> = {}): Promise<DocumentAiRest> {
  const guard = new FinancialGuard(config.pool, config.quotes, 100, OCR_VERIFICATION_RUN_ID);
  const fixture = syntheticOcrPdf();
  const body = JSON.stringify({ rawDocument: { content: fixture.toString('base64'), mimeType: 'application/pdf' } });
  const quote = guard.quote(OCR_VERIFICATION_SCOPE, { requestBytes: Buffer.byteLength(body), pages: 1, outputTokens: 0 });
  // A verification quote must not borrow the larger production monthly ceiling.
  if (quote.upperBoundCents > 100 || quote.maxPages !== 1) throw new Error('VERIFICATION_QUOTE_EXCEEDS_APPROVAL');
  const row = (await config.pool.query('SELECT limit_cents,authorization_evidence FROM financial_runs WHERE id=$1', [OCR_VERIFICATION_RUN_ID])).rows[0];
  if (row?.limit_cents !== 100 || row?.authorization_evidence !== OCR_VERIFICATION_APPROVAL) throw new Error('VERIFICATION_APPROVAL_MISMATCH');
  const tokens = await loadServiceAccountProvider(config.keyPath, ['https://www.googleapis.com/auth/cloud-platform'], options);
  return new DocumentAiRest({
    baseUrl: 'https://europe-west2-documentai.googleapis.com', projectId: 'clever-rite-515818-b7',
    location: 'europe-west2', processorId: '6b43766029d02cb3', tokens, financialGuard: guard,
    maxPages: 1, maxBytes: fixture.length,
    // This is NOT a general scanner bypass: only the exact generated fixture is admitted.
    preflightScanner: { scan: async (bytes, mime) => ({ status: mime === 'application/pdf' && bytes.equals(fixture) ? 'PASSED' : 'QUARANTINED' }) },
  }, { ...options, retries: 0 });
}

export async function runSyntheticOcrVerification(config: Parameters<typeof buildSyntheticOcrVerification>[0], options: Pick<RetryOptions, 'fetchImpl'> = {}) {
  const startedAt = new Date().toISOString();
  let providerRequestId: string | null = null;
  let httpStatus: number | null = null;
  let paidTransmissions = 0;
  let pageCount: number | null = null;
  let textSha256: string | null = null;
  let outcome = 'VERIFICATION_FAILED';
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url) !== OCR_VERIFICATION_SCOPE && String(url) !== 'https://oauth2.googleapis.com/token') throw new Error('VERIFICATION_SCOPE_DENIED');
    if (String(url) === OCR_VERIFICATION_SCOPE) paidTransmissions++;
    const response = await (options.fetchImpl ?? fetch)(url, init);
    if (String(url) === OCR_VERIFICATION_SCOPE) {
      httpStatus = response.status;
      const id = response.headers.get('x-goog-request-id') ?? response.headers.get('x-request-id');
      providerRequestId = id && /^[a-zA-Z0-9._:/=-]{1,200}$/.test(id) ? id : null;
    }
    return response;
  };
  try {
    const ocr = await buildSyntheticOcrVerification(config, { fetchImpl });
    const result = await ocr.process(syntheticOcrPdf(), 'application/pdf');
    pageCount = result.pages.length;
    textSha256 = createHash('sha256').update(result.fullText).digest('hex');
    outcome = 'OCR_SUCCEEDED';
  } catch (error) {
    // Never echo provider bodies, URLs, filesystem errors, credentials or arbitrary exceptions.
    const code = error instanceof Error ? error.message : '';
    if (/^(FINANCIAL_[A-Z_]+|VERIFICATION_[A-Z_]+|PROVIDER_ERROR|PROVIDER_UNAVAILABLE|INVALID_SERVICE_ACCOUNT_KEY|GOOGLE_AUTH_[A-Z_]+)$/.test(code)) outcome = code;
  }
  const reservations = (await config.pool.query(`SELECT id,created_at,scope,reserved_cents,actual_cents,reconciled_at
    FROM financial_reservations WHERE run_id=$1 ORDER BY created_at,id`, [OCR_VERIFICATION_RUN_ID])).rows;
  const authorization = (await config.pool.query('SELECT id,limit_cents,spent_cents,held_cents FROM financial_runs WHERE id=$1', [OCR_VERIFICATION_RUN_ID])).rows[0] ?? null;
  return { startedAt, finishedAt: new Date().toISOString(), outcome, httpStatus, paidTransmissions, providerRequestId,
    pageCount, textSha256, invoiceConfirmed: false, authorization, reservations };
}
