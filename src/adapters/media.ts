export interface MediaAsset {
  readonly bytes: Buffer;
  readonly mimeType: string;
  readonly filename?: string;
}

export interface MediaResolution {
  readonly url: string;
  readonly bearerToken: string;
  readonly mimeType?: string;
}

export interface MediaProvider {
  resolve(mediaId: string): Promise<MediaResolution>;
  download(resolution: MediaResolution, limits?: { readonly maxBytes: number }): Promise<MediaAsset>;
}

const PROVIDER_HOST = 'graph.facebook.com';

// The Media ID comes from a signed Meta webhook. URLs supplied by a student are
// never accepted, and bearer tokens are only sent to the allowlisted provider host.
export class MockMediaProvider implements MediaProvider {
  readonly assets = new Map<string, MediaAsset>();

  async resolve(mediaId: string): Promise<MediaResolution> {
    const asset = this.assets.get(mediaId);
    return {
      url: `https://${PROVIDER_HOST}/v21.0/${encodeURIComponent(mediaId)}`,
      bearerToken: 'mock-bearer-token',
      ...(asset ? { mimeType: asset.mimeType } : {}),
    };
  }

  async download(resolution: MediaResolution): Promise<MediaAsset> {
    const url = new URL(resolution.url);
    if (url.hostname !== PROVIDER_HOST || resolution.bearerToken !== 'mock-bearer-token') {
      throw new Error('MEDIA_SOURCE_NOT_ALLOWED');
    }
    const mediaId = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
    const asset = this.assets.get(mediaId);
    if (!asset) throw new Error('MEDIA_UNAVAILABLE');
    return asset;
  }
}

export type MediaRejection =
  | 'UNSUPPORTED_TYPE' | 'OVERSIZE' | 'TOO_MANY_PAGES' | 'CORRUPT_OR_ENCRYPTED' | 'MIME_MISMATCH';

export interface MediaValidation {
  readonly ok: boolean;
  readonly reason?: MediaRejection;
  readonly pageCount: number;
  readonly byteSize: number;
}

const ALLOWED = new Map<string, 'PDF' | 'JPEG' | 'PNG'>([
  ['application/pdf', 'PDF'],
  ['image/jpeg', 'JPEG'],
  ['image/png', 'PNG'],
]);

function magicKind(bytes: Buffer): 'PDF' | 'JPEG' | 'PNG' | null {
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'PDF';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'JPEG';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'PNG';
  return null;
}

export function validateMedia(
  asset: MediaAsset,
  limits: { readonly maxBytes: number; readonly maxPages: number },
): MediaValidation {
  const kind = ALLOWED.get(asset.mimeType);
  if (kind === undefined) return { ok: false, reason: 'UNSUPPORTED_TYPE', pageCount: 0, byteSize: asset.bytes.length };
  if (asset.bytes.length > limits.maxBytes) return { ok: false, reason: 'OVERSIZE', pageCount: 0, byteSize: asset.bytes.length };
  if (magicKind(asset.bytes) !== kind) {
    return { ok: false, reason: 'MIME_MISMATCH', pageCount: 0, byteSize: asset.bytes.length };
  }
  const text = asset.bytes.toString('latin1');
  if (text.includes('/Encrypt')) {
    return { ok: false, reason: 'CORRUPT_OR_ENCRYPTED', pageCount: 0, byteSize: asset.bytes.length };
  }
  const pageCount = kind === 'PDF'
    ? Math.max(1, (text.match(/\/Type\s*\/Page(?!s)/g) ?? []).length)
    : 1;
  if (pageCount > limits.maxPages) {
    return { ok: false, reason: 'TOO_MANY_PAGES', pageCount, byteSize: asset.bytes.length };
  }
  return { ok: true, pageCount, byteSize: asset.bytes.length };
}

export function syntheticPdf(pages = 1, encrypted = false): Buffer {
  const body = Array.from({ length: pages }, (_, i) =>
    `1 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n%page-${i}\n`).join('');
  return Buffer.from(`%PDF-1.4\n${encrypted ? '/Encrypt 1 0 R\n' : ''}${body}%%EOF\n`, 'latin1');
}

export function syntheticPng(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('synthetic-png-payload', 'latin1'),
  ]);
}
