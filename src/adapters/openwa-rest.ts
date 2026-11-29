import { ProviderHttpError, requestBytesWithMeta, requestJson, type RetryOptions } from './http.js';
import type { OutboundMessage, SendResult, WhatsAppGateway } from './whatsapp.js';
import type { MediaAsset, MediaProvider, MediaResolution } from './media.js';
import { decodeOpenWaMediaId } from '../conversation/openwa-webhook.js';

export interface OpenWaConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly sessionId: string;
  /** v5 Easy API is the default. session-api is only for the older custom gateway. */
  readonly protocol?: 'easy-api' | 'session-api';
  readonly timeoutMs?: number;
}

interface OpenWaSendResponse {
  messageId?: string;
  success?: boolean;
  data?: unknown;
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
    const easyApi = this.config.protocol !== 'session-api';
    const response = await requestJson<OpenWaSendResponse>({
      url: easyApi ? `${this.baseUrl}/api/messages/sendText` : `${this.sessionPath}/messages/send-text`,
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(easyApi
        ? { to: this.chatIdFor(destination), content: this.renderText(message) }
        : { chatId: this.chatIdFor(destination), text: this.renderText(message) }),
      timeoutMs: this.config.timeoutMs,
    }, easyApi ? { ...this.options, retries: 0 } : this.options).catch((error: unknown) => {
      // Easy API sendText has no idempotency contract. Even HTTP 500 can follow
      // a successful WhatsApp send: quarantine rather than let outbox resend.
      if (easyApi && error instanceof ProviderHttpError) return null;
      throw error;
    });

    const body = response?.body;
    const id = body === null || typeof body !== 'object' ? undefined : easyApi
      ? (body.success === true && typeof body.data === 'string'
        && /^(true|false)_[^\s_]+@[^\s_]+_[^\s]+$/.test(body.data) ? body.data : undefined)
      : body.messageId;
    return {
      providerMessageId: id !== undefined && id.length > 0 ? id : `openwa-unknown:${Date.now()}`,
      state: id !== undefined && id.length > 0 ? 'SENT' : 'UNKNOWN',
    };
  }

  async resolve(mediaId: string): Promise<MediaResolution> {
    if (this.config.protocol !== 'session-api') throw new Error('OPENWA_EASY_API_MEDIA_DISABLED');
    const decoded = decodeOpenWaMediaId(mediaId);
    if (decoded === null) throw new Error('OPENWA_MEDIA_ID_INVALID');
    return {
      url: `${this.sessionPath}/messages/${encodeURIComponent(decoded.chatId)}`
        + `/${encodeURIComponent(decoded.messageId)}/media`,
      bearerToken: this.config.apiKey,
    };
  }

  async download(resolution: MediaResolution, limits?: { readonly maxBytes: number }): Promise<MediaAsset> {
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
      redirect: 'error',
    }, { ...this.options, maxBytes: limits?.maxBytes ?? 15 * 1024 * 1024 });
    return {
      bytes: result.bytes,
      mimeType: result.contentType ?? resolution.mimeType ?? 'application/octet-stream',
    };
  }
}
