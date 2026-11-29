import { expect, it } from 'vitest';

it('never approves image bytes on AV alone when the isolated image decoder is unavailable', async () => {
  const scanner = new NativeScanner({ clamBinary: '/bin/true' });
  await expect(scanner.scan(Buffer.from('not a PNG'), 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
});
import { NativeScanner } from '../../src/security/scanner.js';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
import { loadConfig } from '../../src/config.js';

it('passes configured byte admission through production runtime construction', async () => {
  const providers = await buildRuntimeProviders(loadConfig({ DATABASE_URL: 'postgresql://synthetic',
    SCANNER_MODE: 'native', MAX_FILE_BYTES: '4', MAX_PAGES: '2',
  }));
  await expect(providers.scanner.scan(Buffer.alloc(5), 'image/png')).resolves.toEqual({
    status: 'QUARANTINED', reason: 'OVERSIZE',
  });
});

it('rejects over-limit bytes before invoking an unavailable scanner', async () => {
  const scanner = new NativeScanner({ maxBytes: 4, clamBinary: '/missing-clam' });
  await expect(scanner.scan(Buffer.alloc(5), 'image/png')).resolves.toEqual({
    status: 'QUARANTINED', reason: 'OVERSIZE',
  });
});

it('refuses scratch admission when the free-space reserve cannot be met', async () => {
  const scanner = new NativeScanner({ minFreeBytes: Number.MAX_SAFE_INTEGER, clamBinary: '/missing-clam' });
  await expect(scanner.scan(Buffer.alloc(1), 'image/png')).rejects.toThrow('SCANNER_STORAGE_UNAVAILABLE');
});

it('bounds concurrent scans per instance and releases capacity after failure', async () => {
  const scanner = new NativeScanner({ clamBinary: '/missing-clam' });
  const first = expect(scanner.scan(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
  await expect(scanner.scan(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('SCANNER_BUSY');
  await first;
  await expect(scanner.scan(Buffer.from('synthetic'), 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
});
