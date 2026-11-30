export interface OcrPage {
  readonly pageNumber: number;
  readonly text: string;
  readonly confidence: number;
}

export interface OcrResult {
  readonly schemaVersion: string;
  readonly processorVersion: string;
  readonly location: string;
  readonly pages: readonly OcrPage[];
  readonly fullText: string;
}

export interface OcrProvider {
  readonly schemaVersion: string;
  process(bytes: Buffer, mimeType: string, authorizeAttempt?: () => Promise<void>): Promise<OcrResult>;
}

export interface OcrLine {
  readonly page: number;
  readonly text: string;
}

// Synthetic fixture builder. Text is embedded as PDF comments so the same
// bytes can drive OCR, layout and evidence tests without external files.
export function syntheticOcrPdf(lines: readonly OcrLine[]): Buffer {
  const body = lines.map((line) => `%OCR:${line.page}:${line.text}`).join('\n');
  return Buffer.from(`%PDF-1.4\n${body}\n%%EOF\n`, 'utf8');
}

export class MockDocumentAi implements OcrProvider {
  readonly schemaVersion = 'document-ai-ocr:mock-1';
  readonly processorVersion = 'mock-ocr-processor-v1';

  constructor(readonly location = 'eu') {}

  async process(bytes: Buffer, _mimeType: string): Promise<OcrResult> {
    const text = bytes.toString('utf8');
    const pages = new Map<number, string[]>();
    for (const line of text.split('\n')) {
      const match = /^%OCR:(\d+):(.*)$/.exec(line.trim());
      if (!match) continue;
      const page = Number(match[1]);
      pages.set(page, [...(pages.get(page) ?? []), match[2] ?? '']);
    }
    const result = [...pages.entries()]
      .sort(([a], [b]) => a - b)
      .map(([pageNumber, lines]) => ({
        pageNumber,
        text: lines.join('\n'),
        confidence: 0.98,
      }));
    if (result.length === 0) result.push({ pageNumber: 1, text: '', confidence: 0 });
    return {
      schemaVersion: this.schemaVersion,
      processorVersion: this.processorVersion,
      location: this.location,
      pages: result,
      fullText: result.map((page) => page.text).join('\n'),
    };
  }
}
