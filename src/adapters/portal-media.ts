import { ProviderHttpError } from './http.js';
import type { MediaAsset, MediaProvider, MediaResolution } from './media.js';
import type { StagingStorage } from './storage.js';

const STAGED_PREFIX = 'staged:';

function safeStagingKey(mediaId: string): string {
  if (!mediaId.startsWith(STAGED_PREFIX)) {
    throw new Error('PORTAL_MEDIA_ID_INVALID');
  }
  const key = mediaId.slice(STAGED_PREFIX.length);
  if (key.length === 0 || key.includes('\0') || key.startsWith('/') || key.includes('\\') || key.split('/').includes('..')) {
    throw new Error('PORTAL_MEDIA_KEY_INVALID');
  }
  return key;
}

/**
 * Reads pre-staged AES-256-GCM encrypted portal uploads directly from local NVMe
 * staging. Never performs external HTTP requests (SSRF-impossible).
 */
export class StagedPortalMediaProvider implements MediaProvider {
  constructor(
    private readonly storage: StagingStorage,
    private readonly storageKey: Buffer,
  ) {}

  async resolve(mediaId: string): Promise<MediaResolution> {
    safeStagingKey(mediaId);
    return { url: mediaId, bearerToken: '' };
  }

  async download(resolution: MediaResolution, limits?: { readonly maxBytes: number }): Promise<MediaAsset> {
    const key = safeStagingKey(resolution.url);
    const bytes = await this.storage.read(key, this.storageKey);
    if (limits && bytes.byteLength > limits.maxBytes) {
      throw new ProviderHttpError('INVALID_INPUT', 'MEDIA_DOWNLOAD_OVERSIZE', 413, null);
    }
    return {
      bytes,
      mimeType: resolution.mimeType ?? 'application/octet-stream',
    };
  }
}

/**
 * Used in PROVIDER_MODE=mock so both staged portal uploads and legacy mock-media
 * tests work seamlessly.
 */
export class PortalOrMockMediaProvider implements MediaProvider {
  constructor(
    private readonly portal: StagedPortalMediaProvider,
    private readonly mock: MediaProvider,
  ) {}

  resolve(mediaId: string): Promise<MediaResolution> {
    return mediaId.startsWith(STAGED_PREFIX)
      ? this.portal.resolve(mediaId)
      : this.mock.resolve(mediaId);
  }

  download(resolution: MediaResolution, limits?: { readonly maxBytes: number }): Promise<MediaAsset> {
    return resolution.url.startsWith(STAGED_PREFIX)
      ? this.portal.download(resolution, limits)
      : this.mock.download(resolution, limits);
  }
}
