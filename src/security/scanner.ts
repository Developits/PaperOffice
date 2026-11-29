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
  readonly maxBytes?: number;
  readonly maxPages?: number;
  readonly minFreeBytes?: number;
  readonly scratchRoot?: string;
}

// Native tools invoked via execFile (never a shell). The caller/deployment must
// provide OS isolation; this class does not create a security sandbox.
// Fails closed if the scanner binary is missing, times out, or errors unexpectedly.
export class NativeScanner implements FileScanner {
  private readonly clamBinary: string;
  private readonly qpdfBinary: string;
  private readonly timeoutMs: number;

  constructor(private readonly config: NativeScannerConfig = {}) {
    this.clamBinary = config.clamBinary ?? 'clamdscan';
    this.qpdfBinary = config.qpdfBinary ?? 'qpdf';
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  private busy = false;

  async scan(bytes: Buffer, mimeType: string): Promise<ScanResult> {
    if (this.busy) throw new Error('SCANNER_BUSY');
    this.busy = true;
    try {
      return await this.scanFile(bytes, mimeType);
    } finally {
      this.busy = false;
    }
  }

  private async scanFile(bytes: Buffer, mimeType: string): Promise<ScanResult> {
    if (bytes.length === 0) return { status: 'QUARANTINED', reason: 'EMPTY_FILE' };
    if (bytes.length > (this.config.maxBytes ?? 15 * 1024 * 1024)) {
      return { status: 'QUARANTINED', reason: 'OVERSIZE' };
    }
    const scratchRoot = this.config.scratchRoot ?? tmpdir();
    try {
      const disk = await statfs(scratchRoot, { bigint: true });
      if (disk.bavail * disk.bsize < BigInt(bytes.length) + BigInt(this.config.minFreeBytes ?? 64 * 1024 * 1024)) {
        throw new Error('SCANNER_STORAGE_UNAVAILABLE');
      }
    } catch {
      throw new Error('SCANNER_STORAGE_UNAVAILABLE');
    }
    const scratch = await mkdtemp(join(scratchRoot, 'paperoffice-scan-'));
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
          await execFileAsync(this.qpdfBinary, ['--is-encrypted', target], {
            timeout: this.timeoutMs, maxBuffer: 1024,
          });
          return { status: 'QUARANTINED', reason: 'CORRUPT_OR_ENCRYPTED' };
        } catch (error) {
          // qpdf documents exit 2 for an unencrypted file; --check below
          // still rejects malformed input. Any other failure is unavailable.
          if ((error as { code?: number | string }).code !== 2) {
            throw new Error('SCANNER_UNAVAILABLE');
          }
        }
        try {
          await execFileAsync(this.qpdfBinary, ['--check', target], {
            timeout: this.timeoutMs,
            maxBuffer: 1024 * 1024,
          });
          const { stdout } = await execFileAsync(this.qpdfBinary, ['--show-npages', target], {
            timeout: this.timeoutMs,
            maxBuffer: 1024,
          });
          const pages = Number(stdout.trim());
          if (!Number.isSafeInteger(pages) || pages < 1) {
            return { status: 'QUARANTINED', reason: 'PDF_VALIDATION_FAILED' };
          }
          if (pages > (this.config.maxPages ?? 15)) {
            return { status: 'QUARANTINED', reason: 'TOO_MANY_PAGES' };
          }
        } catch (error) {
          const err = error as { code?: number | string };
          if (err.code === 'ENOENT') throw new Error('SCANNER_UNAVAILABLE');
          return { status: 'QUARANTINED', reason: 'PDF_VALIDATION_FAILED' };
        }
      }

      if (mimeType === 'image/png' || mimeType === 'image/jpeg') {
        try {
          await execFileAsync('/opt/image-python/bin/python3.14', ['-I', '/validator/image-validator.py', target, mimeType], {
            timeout: Math.min(this.timeoutMs, 5000), maxBuffer: 1024,
            env: { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch },
          });
        } catch (error) {
          if ((error as { code?: number | string }).code === 1) return { status: 'QUARANTINED', reason: 'IMAGE_VALIDATION_FAILED' };
          throw new Error('SCANNER_UNAVAILABLE');
        }
      } else if (mimeType !== 'application/pdf') return { status: 'QUARANTINED', reason: 'UNSUPPORTED_MIME' };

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
