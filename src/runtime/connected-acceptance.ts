import { randomUUID, createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { DocumentAiRest } from '../adapters/document-ai-rest.js';
import { VertexAiRest } from '../adapters/vertex-ai-rest.js';
import { loadServiceAccountProvider } from '../adapters/google-auth.js';
import type { RetryOptions } from '../adapters/http.js';
import type { StagingStorage } from '../adapters/storage.js';
import { FinancialGuard } from '../security/financial-guard.js';
import { OCR_VERIFICATION_RUN_ID, OCR_VERIFICATION_SCOPE } from './synthetic-ocr-verification.js';

export const ACCEPTANCE_VERTEX_SCOPE = 'https://aiplatform.eu.rep.googleapis.com/v1/projects/clever-rite-515818-b7/locations/eu/publishers/google/models/gemini-3.1-flash-lite:generateContent';
export const ACCEPTANCE_APPROVAL_SCOPE = 'SYNTHETIC_CONNECTED_2_OCR_PAGES_2_VERTEX_GEMINI_3_1_FLASH_LITE_EU_NO_RETRIES';
export function acceptancePdf(category: string): Buffer {
  if (!['PASSPORT', 'HSC_CERT'].includes(category)) throw new Error('ACCEPTANCE_CATEGORY_DENIED');
  const lines = category === 'PASSPORT'
    ? ['SYNTHETIC DEMO PASSPORT - NOT A REAL DOCUMENT', 'Full name: SYNTHETIC DEMO STUDENT', 'Passport number: DEMO000099', 'Nationality: BGD', 'Issuing country: BGD', 'Date of birth: 2000-01-02', 'Expiry date: 2030-01-01']
    : ['SYNTHETIC DEMO HSC CERTIFICATE - NOT A REAL DOCUMENT', 'Student: SYNTHETIC DEMO STUDENT', 'Institution: SYNTHETIC DEMO BOARD', 'Passing year: 2021', 'GPA: 4.50', 'Grading scale: 5'];
  const text = `BT /F1 14 Tf 40 740 Td ${lines.map((line, i) => `${i ? '0 -32 Td ' : ''}(${line}) Tj`).join(' ')} ET\n`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}endstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

export function acceptancePlan() {
  const ai = new VertexAiRest({ baseUrl: 'https://aiplatform.eu.rep.googleapis.com', projectId: 'clever-rite-515818-b7', location: 'eu', modelId: 'gemini-3.1-flash-lite', tokens: { getToken: async () => { throw new Error('PREFLIGHT_NO_AUTH'); } }, maxInputChars: 6000, maxOutputTokens: 4096 });
  const requests = ['PASSPORT', 'HSC_CERT'].flatMap(category => {
    const pdf = acceptancePdf(category);
    const body = JSON.stringify({ rawDocument: { content: pdf.toString('base64'), mimeType: 'application/pdf' } });
    const vertex = ai.preview({ schemaVersion: 'PREFLIGHT_TEMPLATE_NOT_PROVIDER_RESULT', processorVersion: '6b43766029d02cb3', location: 'europe-west2', fullText: '<ACTUAL_OCR_TEXT_UP_TO_6000_CHARACTERS>', pages: [{ pageNumber: 1, text: '', confidence: 1 }] }, category);
    return [{ category, url: OCR_VERIFICATION_SCOPE, method: 'POST', body, requestBytes: Buffer.byteLength(body), pages: 1, outputTokens: 0 }, { category, url: vertex.url, method: 'POST', body: vertex.body, requestBytes: 'ACTUAL_OCR_DEPENDENT_MAX_65536', pages: 1, outputTokens: 4096 }];
  });
  return { ocrPages: 2, vertexCalls: 2, retries: 0, model: 'gemini-3.1-flash-lite', location: 'eu', oauthScopes: ['https://www.googleapis.com/auth/cloud-platform'], pricing: 'PENDING_OPERATOR_REVIEWED_EUR_QUOTES', extraAllowanceCents: null, priorAllowance: '100_CENTS_HELD_UNRESOLVED_NOT_REUSABLE', requests, vertexBounds: { maxRequestBytes: 65536, maxInputTokens: 1048576, inputTokenBound: 'GEMINI_3_1_FLASH_LITE_FULL_CONTEXT', maxOutputTokens: 4096, thinking: 'MINIMAL_BILLED_WITHIN_REVIEWED_TOTAL_BOUND', candidateCount: 1 }, approvalRequired: ACCEPTANCE_APPROVAL_SCOPE };
}

export async function buildConnectedAcceptance(config: { ledger: Pool; runId: string; approvalEvidence: string; quotes: unknown; keyPath: string; storage: StagingStorage; evidenceKey: Buffer }, options: Pick<RetryOptions, 'fetchImpl'> = {}) {
  if (config.runId === OCR_VERIFICATION_RUN_ID || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(config.runId) || !config.approvalEvidence.startsWith(ACCEPTANCE_APPROVAL_SCOPE + ':')) throw new Error('ACCEPTANCE_FRESH_SCOPED_APPROVAL_REQUIRED');
  const row = (await config.ledger.query('SELECT authorization_evidence,limit_cents::int,spent_cents::int,held_cents::int FROM financial_runs WHERE id=$1', [config.runId])).rows[0];
  if (!row || row.authorization_evidence !== config.approvalEvidence || row.spent_cents !== 0 || row.held_cents !== 0) throw new Error('ACCEPTANCE_APPROVAL_MISMATCH_OR_ALREADY_ATTEMPTED');
  const guard = new FinancialGuard(config.ledger, config.quotes, 500, config.runId);
  const ocrQuote = guard.quote(OCR_VERIFICATION_SCOPE, { requestBytes: 4096, pages: 1, outputTokens: 0 });
  const vertexQuote = guard.quote(ACCEPTANCE_VERTEX_SCOPE, { requestBytes: 65536, pages: 1, outputTokens: 4096 });
  if (2 * (ocrQuote.upperBoundCents + vertexQuote.upperBoundCents) > row.limit_cents) throw new Error('ACCEPTANCE_TOTAL_QUOTE_EXCEEDS_APPROVAL');
  // Prove evidence persistence before loading credentials or admitting a paid attempt.
  await config.storage.put(`evidence/${config.runId}/preflight.json`, Buffer.from(JSON.stringify(acceptancePlan())), config.evidenceKey);
  const tokens = await loadServiceAccountProvider(config.keyPath, ['https://www.googleapis.com/auth/cloud-platform'], options);
  const capture = (provider: string): NonNullable<RetryOptions['captureResponse']> => async response => {
    await config.storage.put(`evidence/${config.runId}/${provider}-${randomUUID()}.json`, Buffer.from(JSON.stringify({ ...response, receivedAt: new Date().toISOString(), bodySha256: createHash('sha256').update(response.body).digest('hex') })), config.evidenceKey);
  };
  let ocrCalls = 0, vertexCalls = 0;
  const ocr = new DocumentAiRest({ baseUrl: 'https://europe-west2-documentai.googleapis.com', projectId: 'clever-rite-515818-b7', location: 'europe-west2', processorId: '6b43766029d02cb3', tokens, financialGuard: guard, maxPages: 1, maxBytes: 2048, preflightScanner: { scan: async (bytes, mime) => ({ status: mime === 'application/pdf' && ['PASSPORT', 'HSC_CERT'].some(c => bytes.equals(acceptancePdf(c))) ? 'PASSED' : 'QUARANTINED' }) } }, { ...options, retries: 0, captureResponse: capture('ocr') });
  const ai = new VertexAiRest({ baseUrl: 'https://aiplatform.eu.rep.googleapis.com', projectId: 'clever-rite-515818-b7', location: 'eu', modelId: 'gemini-3.1-flash-lite', tokens, financialGuard: guard, maxInputChars: 6000, maxOutputTokens: 4096 }, { ...options, retries: 0, captureResponse: capture('vertex') });
  return {
    ocr: { schemaVersion: ocr.schemaVersion, process: async (...args: Parameters<typeof ocr.process>) => { if (++ocrCalls > 2) throw new Error('ACCEPTANCE_CALL_COUNT_EXCEEDED'); return ocr.process(...args); } },
    ai: { modelId: ai.modelId, extract: async (...args: Parameters<typeof ai.extract>) => { if (++vertexCalls > 2) throw new Error('ACCEPTANCE_CALL_COUNT_EXCEEDED'); return ai.extract(...args); } },
  };
}
