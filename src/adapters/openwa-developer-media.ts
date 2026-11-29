import { ProviderHttpError, requestBytesWithMeta, type RetryOptions } from './http.js';
import type { MediaAsset, MediaProvider, MediaResolution } from './media.js';
import type { OpenWaConfig } from './openwa-rest.js';
import { decodeOpenWaMediaId, encodeOpenWaMediaId } from '../conversation/openwa-webhook.js';

/** Explicit developer staging seam, selected only by opt-in runtime configuration.
 * Uses the pinned v5 getMessageById/decryptMedia contract, not the legacy session API.
 * Consent, quotas and native validation remain the ingest worker's responsibility.
 */
export class OpenWaDeveloperMediaProvider implements MediaProvider {
  private readonly base: string;
  private readonly allowed: ReadonlySet<string>;

  constructor(
    private readonly config: OpenWaConfig & { readonly allowedChatIds: readonly string[] },
    private readonly options: RetryOptions = {},
  ) {
    const base = new URL(config.baseUrl);
    if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username || base.password
        || base.pathname !== '/' || base.search || base.hash || config.allowedChatIds.length === 0
        || config.allowedChatIds.some((id) => !/^\d{7,15}@c\.us$/.test(id))) {
      throw new Error('OPENWA_DEVELOPER_MEDIA_CONFIGURATION');
    }
    this.base = base.origin;
    this.allowed = new Set(config.allowedChatIds);
  }

  async resolve(mediaId: string): Promise<MediaResolution> {
    const decoded = decodeOpenWaMediaId(mediaId);
    if (!decoded || encodeOpenWaMediaId(decoded.chatId, decoded.messageId) !== mediaId
        || !this.allowed.has(decoded.chatId)
        || !decoded.messageId.startsWith(`false_${decoded.chatId}_`)
        || !/^false_[0-9]+@c\.us_[A-Za-z0-9]+$/.test(decoded.messageId)) {
      throw new Error('OPENWA_MEDIA_ID_INVALID');
    }
    // No external URL or media key from the webhook is used as a download target.
    return { url: `${this.base}/api/messages/get?messageId=${encodeURIComponent(decoded.messageId)}`,
      bearerToken: mediaId };
  }

  async download(resolution: MediaResolution, limits = { maxBytes: 15 * 1024 * 1024 }): Promise<MediaAsset> {
    const expected = await this.resolve(resolution.bearerToken);
    if (resolution.url !== expected.url) throw new Error('MEDIA_URL_NOT_ALLOWED');
    if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1 || limits.maxBytes > 15 * 1024 * 1024) {
      throw new Error('INVALID_DOWNLOAD_LIMIT');
    }
    const deadline = Date.now() + (this.config.timeoutMs ?? 30_000);
    const request = async (url: string, maxBytes: number, body?: string): Promise<unknown> => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new ProviderHttpError('TIMEOUT', 'MEDIA_DOWNLOAD_TIMEOUT', null, null);
      const response = await requestBytesWithMeta({ url, method: body === undefined ? 'GET' : 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-api-key': this.config.apiKey },
        ...(body === undefined ? {} : { body }), timeoutMs: remaining, redirect: 'error',
      }, { ...this.options, retries: 0, maxBytes });
      try { return JSON.parse(response.bytes.toString('utf8')); }
      catch { throw new Error('OPENWA_MEDIA_RESPONSE_INVALID'); }
    };
    const lookup = await request(expected.url, 64 * 1024) as { success?: boolean; data?: Record<string, unknown> } | null;
    const message = lookup?.data;
    const decoded = decodeOpenWaMediaId(resolution.bearerToken)!;
    if (lookup?.success !== true || !message || message.id !== decoded.messageId
        || message.from !== decoded.chatId || (message.chatId !== undefined && message.chatId !== decoded.chatId)
        || message.fromMe !== false || message.isGroupMsg === true || message.isGroup === true
        || !['document', 'image'].includes(String(message.type))) {
      throw new Error('OPENWA_MEDIA_MESSAGE_MISMATCH');
    }
    const response = await request(`${this.base}/api/media/decrypt`,
      4 * Math.ceil(limits.maxBytes / 3) + 1024, JSON.stringify({ message })) as { success?: boolean; data?: unknown } | null;
    const match = response?.success === true && typeof response.data === 'string'
      ? /^data:(application\/pdf|image\/jpeg|image\/png);base64,([A-Za-z0-9+/]*={0,2})$/.exec(response.data) : null;
    if (!match || !match[2] || match[2].length % 4 !== 0) throw new Error('OPENWA_MEDIA_RESPONSE_INVALID');
    const size = match[2].length / 4 * 3 - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
    if (size > limits.maxBytes) throw new ProviderHttpError('INVALID_INPUT', 'MEDIA_DOWNLOAD_OVERSIZE', 200, null);
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.toString('base64') !== match[2]) throw new Error('OPENWA_MEDIA_RESPONSE_INVALID');
    return { bytes, mimeType: match[1]! };
  }
}

function isPrivateOpenWaHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || /^[a-z0-9][a-z0-9-]{0,62}$/.test(hostname);
}

/** Production v5 OpenWA media provider using bounded getMessageById/decryptMedia.
 * Restricts transport to loopback or private single-label Docker service hostnames,
 * enforces strict inbound message identity checks, byte ceilings, and absolute deadlines.
 */
export class OpenWaV5MediaProvider implements MediaProvider {
  private readonly base: string;
  private readonly allowed: ReadonlySet<string> | null;

  constructor(
    private readonly config: OpenWaConfig & { readonly allowedChatIds?: readonly string[] },
    private readonly options: RetryOptions = {},
  ) {
    const base = new URL(config.baseUrl);
    const list = config.allowedChatIds ?? [];
    if (base.protocol !== 'http:' || !isPrivateOpenWaHost(base.hostname)
        || base.username || base.password
        || base.pathname !== '/' || base.search || base.hash
        || list.some((id) => !/^\d{7,20}@(c\.us|lid)$/.test(id))) {
      throw new Error('OPENWA_V5_MEDIA_CONFIGURATION');
    }
    this.base = base.origin;
    this.allowed = list.length > 0 ? new Set(list) : null;
  }

  async resolve(mediaId: string): Promise<MediaResolution> {
    const decoded = decodeOpenWaMediaId(mediaId);
    if (!decoded || encodeOpenWaMediaId(decoded.chatId, decoded.messageId) !== mediaId
        || !/^\d{7,20}@(c\.us|lid)$/.test(decoded.chatId)
        || (this.allowed !== null && !this.allowed.has(decoded.chatId))
        || !decoded.messageId.startsWith(`false_${decoded.chatId}_`)
        || !/^false_[0-9]+@(c\.us|lid)_[A-Za-z0-9]+$/.test(decoded.messageId)) {
      throw new Error('OPENWA_MEDIA_ID_INVALID');
    }
    return {
      url: `${this.base}/api/messages/get?messageId=${encodeURIComponent(decoded.messageId)}`,
      bearerToken: mediaId,
    };
  }

  async download(resolution: MediaResolution, limits = { maxBytes: 15 * 1024 * 1024 }): Promise<MediaAsset> {
    const expected = await this.resolve(resolution.bearerToken);
    if (resolution.url !== expected.url) throw new Error('MEDIA_URL_NOT_ALLOWED');
    if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes < 1 || limits.maxBytes > 15 * 1024 * 1024) {
      throw new Error('INVALID_DOWNLOAD_LIMIT');
    }
    const deadline = Date.now() + (this.config.timeoutMs ?? 30_000);
    const request = async (url: string, maxBytes: number, body?: string): Promise<unknown> => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new ProviderHttpError('TIMEOUT', 'MEDIA_DOWNLOAD_TIMEOUT', null, null);
      const response = await requestBytesWithMeta({
        url,
        method: body === undefined ? 'GET' : 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-api-key': this.config.apiKey },
        ...(body === undefined ? {} : { body }),
        timeoutMs: remaining,
        redirect: 'error',
      }, { ...this.options, retries: 0, maxBytes });
      try { return JSON.parse(response.bytes.toString('utf8')); }
      catch { throw new Error('OPENWA_MEDIA_RESPONSE_INVALID'); }
    };
    const lookup = await request(expected.url, 64 * 1024) as { success?: boolean; data?: Record<string, unknown> } | null;
    const message = lookup?.data;
    const decoded = decodeOpenWaMediaId(resolution.bearerToken)!;
    if (lookup?.success !== true || !message || message.id !== decoded.messageId
        || message.from !== decoded.chatId || (message.chatId !== undefined && message.chatId !== decoded.chatId)
        || message.fromMe !== false || message.isGroupMsg === true || message.isGroup === true
        || !['document', 'image'].includes(String(message.type))) {
      throw new Error('OPENWA_MEDIA_MESSAGE_MISMATCH');
    }
    const response = await request(
      `${this.base}/api/media/decrypt`,
      4 * Math.ceil(limits.maxBytes / 3) + 1024,
      JSON.stringify({ message }),
    ) as { success?: boolean; data?: unknown } | null;
    const match = response?.success === true && typeof response.data === 'string'
      ? /^data:(application\/pdf|image\/jpeg|image\/png);base64,([A-Za-z0-9+/]*={0,2})$/.exec(response.data) : null;
    if (!match || !match[2] || match[2].length % 4 !== 0) throw new Error('OPENWA_MEDIA_RESPONSE_INVALID');
    const size = match[2].length / 4 * 3 - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
    if (size > limits.maxBytes) throw new ProviderHttpError('INVALID_INPUT', 'MEDIA_DOWNLOAD_OVERSIZE', 200, null);
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.toString('base64') !== match[2]) throw new Error('OPENWA_MEDIA_RESPONSE_INVALID');
    return { bytes, mimeType: match[1]! };
  }
}
