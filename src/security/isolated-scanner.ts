import { request } from 'node:http';
import type { FileScanner, ScanResult } from './scanner.js';

export interface IsolatedScannerConfig {
  readonly socketPath: string;
  readonly maxBytes: number;
  readonly maxPages: number;
  readonly timeoutMs?: number;
}

// No native parser or plaintext scratch in the secret-bearing worker. The only
// transport is a deployment-owned Unix socket (never an input-controlled URL).
export class IsolatedScanner implements FileScanner {
  constructor(private readonly config: IsolatedScannerConfig) {}

  async scan(bytes: Buffer, mimeType: string): Promise<ScanResult> {
    if (bytes.length === 0) return { status: 'QUARANTINED', reason: 'EMPTY_FILE' };
    if (bytes.length > this.config.maxBytes) return { status: 'QUARANTINED', reason: 'OVERSIZE' };
    return new Promise<ScanResult>((resolve, reject) => {
      const unavailable = (): void => { reject(new Error('SCANNER_UNAVAILABLE')); };
      const req = request({
        socketPath: this.config.socketPath, path: '/scan', method: 'POST',
        headers: { 'content-type': mimeType, 'content-length': bytes.length,
          'x-max-pages': this.config.maxPages, 'x-max-bytes': this.config.maxBytes },
        agent: false,
      }, (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => {
          body += chunk.toString('utf8');
          if (body.length > 1024) req.destroy();
        });
        res.on('error', unavailable);
        res.on('end', () => {
          if (res.statusCode !== 200) { unavailable(); return; }
          try {
            const result = JSON.parse(body) as { status?: unknown; reason?: unknown };
            if (result.status === 'PASSED' && result.reason === undefined) resolve({ status: 'PASSED' });
            else if (result.status === 'QUARANTINED' && typeof result.reason === 'string'
              && ['IMAGE_VALIDATION_FAILED', 'UNSUPPORTED_MIME', 'EMPTY_FILE', 'OVERSIZE', 'MALWARE_SIGNATURE', 'CORRUPT_OR_ENCRYPTED', 'PDF_VALIDATION_FAILED', 'TOO_MANY_PAGES'].includes(result.reason)) {
              resolve({ status: 'QUARANTINED', reason: result.reason });
            } else unavailable();
          } catch { unavailable(); }
        });
      });
      // Absolute deadline, not inactivity timeout (slow trickles cannot extend it).
      const timer = setTimeout(() => req.destroy(new Error('SCANNER_UNAVAILABLE')), this.config.timeoutMs ?? 25_000);
      req.on('close', () => clearTimeout(timer));
      req.on('error', unavailable);
      req.end(bytes);
    });
  }
}
