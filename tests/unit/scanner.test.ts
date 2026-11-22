import { describe, expect, it } from 'vitest';
import { MockScanner } from '../../src/security/scanner.mock.js';

describe('scanner fail-closed behaviour', () => {
  it('passes a clean synthetic file and quarantines a known signature', async () => {
    const scanner = new MockScanner();
    expect(await scanner.scan(Buffer.from('clean'), 'application/pdf')).toEqual({ status: 'PASSED' });
    expect(await scanner.scan(Buffer.from('EICAR-SYNTHETIC-SIGNATURE'), 'application/pdf')).toMatchObject({
      status: 'QUARANTINED',
    });
  });

  it('fails closed when the scanner is unavailable', async () => {
    const scanner = new MockScanner();
    scanner.available = false;
    await expect(scanner.scan(Buffer.from('clean'), 'application/pdf')).rejects.toThrow('SCANNER_UNAVAILABLE');
  });
});
