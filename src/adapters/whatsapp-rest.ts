import { requestBytes, requestJson, type RetryOptions } from './http.js';
import type { OutboundMessage, SendResult, WhatsAppGateway } from './whatsapp.js';
import type { MediaAsset, MediaProvider, MediaResolution } from './media.js';

export interface MetaConfig {
  readonly baseUrl: string;
  readonly graphVersion: string;
  readonly phoneNumberId: string;
  readonly accessToken: string;
  readonly allowedDownloadHosts: readonly string[];
  readonly timeoutMs?: number;
}

interface MessagesResponse {
  messages?: Array<{ id?: string }>;
}

interface MediaResponse {
  url?: string;
  mime_type?: string;
}

const MAX_WHATSAPP_TEXT = 4096;

export class MetaWhatsappGateway implements WhatsAppGateway, MediaProvider {
  constructor(
    private readonly config: MetaConfig,
    private readonly options: RetryOptions = {},
  ) {}

  private get auth(): Record<string, string> {
    return { authorization: `Bearer ${this.config.accessToken}` };
  }

  private buildPayload(message: OutboundMessage): Record<string, unknown> {
    const to = message.toWaAddress ?? message.contactId;
    if (message.template !== undefined) {
      const components = message.template.parameters && message.template.parameters.length > 0
        ? [{
          type: 'body',
          parameters: message.template.parameters.map((text) => ({ type: 'text', text })),
        }]
        : [];
      return {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: message.template.name,
          language: { code: message.template.languageCode },
          ...(components.length > 0 ? { components } : {}),
        },
      };
    }

    if (message.buttons !== undefined && message.buttons.length > 0) {
      return {
        messaging_product: 'whatsapp',
        to,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: message.text.slice(0, 1024) },
          action: {
            buttons: message.buttons.slice(0, 3).map((button) => ({
              type: 'reply',
              reply: { id: button.id.slice(0, 256), title: button.title.slice(0, 20) },
            })),
          },
        },
      };
    }

    return {
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: message.text.slice(0, MAX_WHATSAPP_TEXT) },
    };
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const url = `${this.config.baseUrl}/${this.config.graphVersion}/${this.config.phoneNumberId}/messages`;
    const response = await requestJson<MessagesResponse>({
      url,
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.auth },
      body: JSON.stringify(this.buildPayload(message)),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const id = response.body.messages?.[0]?.id;
    return {
      providerMessageId: id ?? `unknown:${Date.now()}`,
      state: id === undefined ? 'UNKNOWN' : 'SENT',
    };
  }

  private assertAllowedMediaUrl(rawUrl: string): void {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) throw new Error('MEDIA_URL_USERINFO_NOT_ALLOWED');
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('MEDIA_PROTOCOL_NOT_ALLOWED');
    // A URL supplied by a student is never accepted; only allowlisted provider hosts are allowed.
    if (!this.config.allowedDownloadHosts.includes(parsed.hostname)) throw new Error('MEDIA_HOST_NOT_ALLOWED');
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    if (parsed.protocol !== 'https:' && !isLoopback) throw new Error('MEDIA_PROTOCOL_NOT_ALLOWED');
  }

  async resolveMedia(mediaId: string): Promise<{ url: string; mimeType: string | null }> {
    const url = `${this.config.baseUrl}/${this.config.graphVersion}/${encodeURIComponent(mediaId)}`;
    const response = await requestJson<MediaResponse>({
      url, method: 'GET', headers: this.auth, timeoutMs: this.config.timeoutMs,
    }, this.options);
    if (response.body.url === undefined) throw new Error('MEDIA_URL_MISSING');
    this.assertAllowedMediaUrl(response.body.url);
    return { url: response.body.url, mimeType: response.body.mime_type ?? null };
  }

  async downloadMedia(url: string, maxBytes = 15 * 1024 * 1024): Promise<Buffer> {
    this.assertAllowedMediaUrl(url);
    return requestBytes({
      url, method: 'GET', headers: this.auth, timeoutMs: this.config.timeoutMs,
    }, { ...this.options, maxBytes, allowedRedirectHosts: this.config.allowedDownloadHosts });
  }

  // MediaProvider contract (shared with MockMediaProvider in stageMedia)
  async resolve(mediaId: string): Promise<MediaResolution> {
    const resolved = await this.resolveMedia(mediaId);
    return {
      url: resolved.url,
      bearerToken: this.config.accessToken,
      ...(resolved.mimeType !== null ? { mimeType: resolved.mimeType } : {}),
    };
  }

  async download(resolution: MediaResolution, limits?: { readonly maxBytes: number }): Promise<MediaAsset> {
    const bytes = await this.downloadMedia(resolution.url, limits?.maxBytes);
    return {
      bytes,
      mimeType: resolution.mimeType ?? 'application/octet-stream',
    };
  }
}
