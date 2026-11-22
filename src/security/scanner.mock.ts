export interface ScanResult {
  readonly status: 'PASSED' | 'QUARANTINED';
  readonly reason?: string;
}

// Local fake for the native scanner/PDF validator. Production must use the
// approved isolated scanner and fail closed when it is unavailable.
export class MockScanner {
  available = true;

  async scan(bytes: Buffer, _mimeType: string): Promise<ScanResult> {
    if (!this.available) throw new Error('SCANNER_UNAVAILABLE');
    if (bytes.includes(Buffer.from('EICAR-SYNTHETIC-SIGNATURE'))) {
      return { status: 'QUARANTINED', reason: 'MALWARE_SIGNATURE' };
    }
    if (bytes.length === 0) return { status: 'QUARANTINED', reason: 'EMPTY_FILE' };
    return { status: 'PASSED' };
  }
}
