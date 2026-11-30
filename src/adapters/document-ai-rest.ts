import { requestJson, type RetryOptions } from './http.js';
import type { TokenProvider } from './google-auth.js';
import type { OcrPage, OcrProvider, OcrResult } from './document-ai.js';
import type { FinancialGuard } from '../security/financial-guard.js';
import type { FileScanner } from '../security/scanner.js';

export interface DocumentAiConfig {
  readonly financialGuard?: FinancialGuard;
  readonly preflightScanner?: FileScanner;
  readonly baseUrl: string;
  readonly projectId: string;
  readonly location: string;
  readonly processorId: string;
  readonly processorVersion?: string;
  readonly tokens: TokenProvider;
  readonly maxBytes?: number;
  readonly maxPages?: number;
  readonly timeoutMs?: number;
}

interface TextSegment {
  startIndex?: string | number;
  endIndex?: string | number;
}

interface RawLayout {
  text?: string;
  confidence?: number;
  textAnchor?: {
    textSegments?: TextSegment[];
  };
}

interface RawPage {
  pageNumber?: number;
  text?: string;
  layout?: RawLayout;
  blocks?: Array<{ layout?: RawLayout }>;
}

interface ProcessResponse {
  document?: {
    text?: string;
    pages?: RawPage[];
  };
}

function sliceAnchorText(fullText: string, layout?: RawLayout): string {
  const segments = layout?.textAnchor?.textSegments;
  if (!segments || segments.length === 0) return '';
  return segments
    .map((seg) => {
      const start = Number(seg.startIndex ?? 0);
      const end = Number(seg.endIndex ?? 0);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return '';
      return fullText.slice(start, end);
    })
    .join('');
}

function extractPageText(fullText: string, page: RawPage): string {
  if (page.text !== undefined) return page.text;
  if (page.layout?.text !== undefined) return page.layout.text;
  const fromLayout = sliceAnchorText(fullText, page.layout);
  if (fromLayout.length > 0) return fromLayout;
  if (page.blocks && page.blocks.length > 0) {
    return page.blocks.map((block) => sliceAnchorText(fullText, block.layout)).join('\n').trim();
  }
  return '';
}

function extractPageConfidence(page: RawPage): number {
  if (typeof page.layout?.confidence === 'number') return page.layout.confidence;
  const confs = (page.blocks ?? [])
    .map((b) => b.layout?.confidence)
    .filter((v): v is number => typeof v === 'number');
  if (confs.length === 0) return 1;
  return confs.reduce((sum, v) => sum + v, 0) / confs.length;
}

// Document AI REST v1 processor with configurable location/version, bounded input,
// and real layout.textAnchor.textSegments slicing into document.text.
export class DocumentAiRest implements OcrProvider {
  readonly schemaVersion = 'document-ai-rest:v1';

  constructor(private readonly config: DocumentAiConfig, private readonly options: RetryOptions = {}) {}

  private get processorPath(): string {
    const base = `projects/${this.config.projectId}/locations/${this.config.location}/processors/${this.config.processorId}`;
    return this.config.processorVersion !== undefined && this.config.processorVersion.length > 0
      ? `${base}/processorVersions/${this.config.processorVersion}:process`
      : `${base}:process`;
  }

  async process(bytes: Buffer, mimeType: string, authorizeAttempt?: () => Promise<void>): Promise<OcrResult> {
    const guard = this.config.financialGuard;
    if (!guard) throw new Error('FINANCIAL_GUARD_REQUIRED');
    const max = this.config.maxBytes ?? 15 * 1024 * 1024;
    if (bytes.length > max) throw new Error('DOCUMENT_TOO_LARGE_FOR_ONLINE_OCR');
    if (!this.config.preflightScanner || (await this.config.preflightScanner.scan(bytes, mimeType)).status !== 'PASSED') throw new Error('FINANCIAL_PAGE_BOUND_UNVERIFIED');
    const url = `${this.config.baseUrl}/v1/${this.processorPath}`;
    const body = JSON.stringify({ rawDocument: { content: bytes.toString('base64'), mimeType } });
    const bounds = { requestBytes: Buffer.byteLength(body), pages: this.config.maxPages ?? 15, outputTokens: 0 };
    guard.quote(url, bounds);
    const token = await this.config.tokens.getToken();
    const response = await requestJson<ProcessResponse>({
      url,
      authorizeAttempt: async () => {
        await authorizeAttempt?.();
        await guard.authorize(url, bounds);
        // Recheck file/expiry after any database admission wait; retain the hold on denial.
        await this.config.tokens.validateToken?.(token);
        await authorizeAttempt?.();
      },
      retryOnlyRateLimit: true,
      redirect: 'error',
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body,
      timeoutMs: this.config.timeoutMs ?? 60_000,
    }, this.options);

    const document = response.body.document;
    if (document === undefined) throw new Error('OCR_RESPONSE_MISSING_DOCUMENT');
    const fullText = document.text ?? '';
    const rawPages = document.pages ?? [];
    const maxPages = this.config.maxPages ?? 15;
    if (rawPages.length > maxPages) {
      await guard.freeze();
      throw new Error('DOCUMENT_TOO_MANY_PAGES_FOR_ONLINE_OCR');
    }

    const pages: OcrPage[] = rawPages.map((page, index) => ({
      pageNumber: page.pageNumber ?? index + 1,
      text: extractPageText(fullText, page),
      confidence: extractPageConfidence(page),
    }));
    if (pages.length === 0) {
      pages.push({ pageNumber: 1, text: fullText, confidence: 1 });
    }
    return {
      schemaVersion: this.schemaVersion,
      processorVersion: this.config.processorVersion || this.config.processorId,
      location: this.config.location,
      pages,
      fullText: fullText || pages.map((page) => page.text).join('\n'),
    };
  }
}
