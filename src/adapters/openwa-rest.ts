import { requestBytesWithMeta, requestJson, type RetryOptions } from './http.js';
import type { OutboundMessage, SendResult, WhatsAppGateway } from './whatsapp.js';
import type { MediaAsset, MediaProvider, MediaResolution } from './media.js';
import { decodeOpenWaMediaId } from '../conversation/openwa-webhook.js';

export interface OpenWaConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly sessionId: string;
  readonly timeoutMs?: number;
}

interface OpenWaSendResponse {
  messageId?: string;
  timestamp?: number;
}

const MAX_WHATSAPP_TEXT = 4096;

// OpenWA is a self-hosted WhatsApp Web gateway. It implements the same outbound and
// media ports as the Gupshup/Meta adapters so the domain layer stays provider-agnostic.
export class OpenWaWhatsappGateway implements WhatsAppGateway, MediaProvider {
  private readonly baseUrl: string;

  constructor(
    private readonly config: OpenWaConfig,
    private readonly options: RetryOptions = {},
  ) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
  }

  private get headers(): Record<string, string> {
    return {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-api-key': this.config.apiKey,
    };
  }

  private get sessionPath(): string {
    return `${this.baseUrl}/api/sessions/${encodeURIComponent(this.config.sessionId)}`;
  }

  // OpenWA addresses chats as `<phone>@c.us` or a privacy id `<id>@lid`. A bare
  // phone number is converted; a full JID is passed through unchanged.
  private chatIdFor(address: string): string {
    const trimmed = address.trim();
    if (trimmed.includes('@')) return trimmed;
    const digits = trimmed.replace(/[^\d]/g, '');
    if (digits.length === 0) throw new Error('OPENWA_INVALID_RECIPIENT');
    return `${digits}@c.us`;
  }

  private renderText(message: OutboundMessage): string {
    // OpenWA does not expose WhatsApp interactive quick-reply buttons. Render the
    // titles as a plain numbered list; the current workflow sends text commands, so
    // no button id is lost in production. Templates are likewise sent as text.
    if (message.buttons !== undefined && message.buttons.length > 0) {
      const options = message.buttons.map((button, index) => `${index + 1}. ${button.title}`);
      return `${message.text}\n\n${options.join('\n')}`.slice(0, MAX_WHATSAPP_TEXT);
    }
    return message.text.slice(0, MAX_WHATSAPP_TEXT);
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const destination = message.toWaAddress ?? message.contactId;
    const response = await requestJson<OpenWaSendResponse>({
      url: `${this.sessionPath}/messages/send-text`,
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify({
        chatId: this.chatIdFor(destination),
        text: this.renderText(message),
      }),
      timeoutMs: this.config.timeoutMs,
    }, this.options);

    const id = response.body.messageId;
    return {
      providerMessageId: id !== undefined && id.length > 0 ? id : `openwa-unknown:${Date.now()}`,
      state: id !== undefined && id.length > 0 ? 'SENT' : 'UNKNOWN',
    };
  }

  async resolve(mediaId: string): Promise<MediaResolution> {
    const decoded = decodeOpenWaMediaId(mediaId);
    if (decoded === null) throw new Error('OPENWA_MEDIA_ID_INVALID');
    return {
      url: `${this.sessionPath}/messages/${encodeURIComponent(decoded.chatId)}`
        + `/${encodeURIComponent(decoded.messageId)}/media`,
      bearerToken: this.config.apiKey,
    };
  }

  async download(resolution: MediaResolution): Promise<MediaAsset> {
    // The URL is built by resolve(), but validate it again before sending the API key:
    // only this OpenWA instance's session media route is acceptable.
    const parsed = new URL(resolution.url);
    const base = new URL(this.baseUrl);
    const expectedPrefix = `/api/sessions/${encodeURIComponent(this.config.sessionId)}/messages/`;
    if (parsed.origin !== base.origin
        || !parsed.pathname.startsWith(expectedPrefix)
        || !parsed.pathname.endsWith('/media')) {
      throw new Error('MEDIA_URL_NOT_ALLOWED');
    }

    const result = await requestBytesWithMeta({
      url: parsed.toString(),
      method: 'GET',
      headers: { accept: '*/*', 'x-api-key': this.config.apiKey },
      timeoutMs: this.config.timeoutMs ?? 30_000,
    }, this.options);
    return {
      bytes: result.bytes,
      mimeType: result.contentType ?? resolution.mimeType ?? 'application/octet-stream',
    };
  }
}
