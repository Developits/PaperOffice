import { execFile } from 'node:child_process';
import { mkdtemp, rm, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ScanResult } from './scanner.mock.js';

const execFileAsync = promisify(execFile);

export type { ScanResult };

export interface FileScanner {
  scan(bytes: Buffer, mimeType: string): Promise<ScanResult>;
}

export interface NativeScannerConfig {
  readonly clamBinary?: string;
  readonly qpdfBinary?: string;
  readonly timeoutMs?: number;
}

// Isolated native scanner invoking ClamAV + qpdf via execFile (never a shell).
// Fails closed if the scanner binary is missing, times out, or errors unexpectedly.
export class NativeScanner implements FileScanner {
  private readonly clamBinary: string;
  private readonly qpdfBinary: string;
  private readonly timeoutMs: number;

  constructor(config: NativeScannerConfig = {}) {
    this.clamBinary = config.clamBinary ?? 'clamdscan';
    this.qpdfBinary = config.qpdfBinary ?? 'qpdf';
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  async scan(bytes: Buffer, mimeType: string): Promise<ScanResult> {
    if (bytes.length === 0) return { status: 'QUARANTINED', reason: 'EMPTY_FILE' };
    const scratch = await mkdtemp(join(tmpdir(), 'paperoffice-scan-'));
    const target = join(scratch, mimeType === 'application/pdf' ? 'input.pdf' : 'input.bin');
    try {
      await writeFile(target, bytes, { mode: 0o600 });

      try {
        await execFileAsync(this.clamBinary, ['--no-summary', target], {
          timeout: this.timeoutMs,
          maxBuffer: 1024 * 1024,
        });
      } catch (error) {
        const err = error as { code?: number | string };
        // ClamAV exit code 1 = virus/malware found; exit code 2 or ENOENT = scanner unavailable.
        if (err.code === 1) return { status: 'QUARANTINED', reason: 'MALWARE_SIGNATURE' };
        throw new Error('SCANNER_UNAVAILABLE');
      }

      if (mimeType === 'application/pdf') {
        try {
          await execFileAsync(this.qpdfBinary, ['--check', target], {
            timeout: this.timeoutMs,
            maxBuffer: 1024 * 1024,
          });
        } catch (error) {
          const err = error as { code?: number | string };
          if (err.code === 'ENOENT') throw new Error('SCANNER_UNAVAILABLE');
          return { status: 'QUARANTINED', reason: 'PDF_VALIDATION_FAILED' };
        }
      }

      return { status: 'PASSED' };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

export async function diskUsagePercent(path: string): Promise<number> {
  const stats = await statfs(path);
  const total = Number(stats.blocks);
  const available = Number(stats.bavail);
  if (total <= 0) return 0;
  return Math.round(((total - available) / total) * 100);
}
