import { describe, expect, it } from 'vitest';
import {
  MockMediaProvider, syntheticPdf, syntheticPng, validateMedia,
} from '../../src/adapters/media.js';

const limits = { maxBytes: 15_728_640, maxPages: 15 };

describe('media validation', () => {
  it('accepts a valid PDF and counts pages without trusting the filename', () => {
    const result = validateMedia({
      bytes: syntheticPdf(3), mimeType: 'application/pdf', filename: 'anything.txt',
    }, limits);
    expect(result.ok).toBe(true);
    expect(result.pageCount).toBe(3);
  });

  it('accepts a PNG with correct magic bytes', () => {
    expect(validateMedia({ bytes: syntheticPng(), mimeType: 'image/png' }, limits).ok).toBe(true);
  });

  it('rejects unsupported, oversized, encrypted, mismatched and too-long files', () => {
    expect(validateMedia({ bytes: Buffer.from('x'), mimeType: 'application/zip' }, limits).reason).toBe('UNSUPPORTED_TYPE');
    expect(validateMedia({ bytes: syntheticPdf(1), mimeType: 'application/pdf' }, { ...limits, maxBytes: 4 }).reason).toBe('OVERSIZE');
    expect(validateMedia({ bytes: syntheticPdf(1, true), mimeType: 'application/pdf' }, limits).reason).toBe('CORRUPT_OR_ENCRYPTED');
    expect(validateMedia({ bytes: syntheticPng(), mimeType: 'application/pdf' }, limits).reason).toBe('MIME_MISMATCH');
    expect(validateMedia({ bytes: syntheticPdf(20), mimeType: 'application/pdf' }, limits).reason).toBe('TOO_MANY_PAGES');
  });

  it('resolves downloads only through the allowlisted provider', async () => {
    const provider = new MockMediaProvider();
    const resolution = await provider.resolve('media-1');
    expect(resolution.url).toContain('graph.facebook.com');
    const forged = { ...await provider.resolve('media-2'), url: 'https://attacker.example/media-2' };
    await expect(provider.download(forged)).rejects.toThrow('MEDIA_SOURCE_NOT_ALLOWED');
  });
});
