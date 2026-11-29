import { requestBytesWithMeta, requestJson, type RetryOptions } from './http.js';
import type { OutboundMessage, SendResult, WhatsAppGateway } from './whatsapp.js';
import type { MediaAsset, MediaProvider, MediaResolution } from './media.js';

export interface GupshupConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly appName: string;
  readonly sourceNumber: string;
  readonly allowedMediaHosts: readonly string[];
  readonly timeoutMs?: number;
}

interface GupshupSendResponse {
  status?: string;
  messageId?: string;
}

const MAX_WHATSAPP_TEXT = 4096;

// Official Gupshup WhatsApp API v1 adapter implementing both outbound messaging
// (text, quick_reply interactive buttons, approved templates) and SSRF-safe media download.
export class GupshupWhatsappGateway implements WhatsAppGateway, MediaProvider {
  constructor(
    private readonly config: GupshupConfig,
    private readonly options: RetryOptions = {},
  ) {}

  private get headers(): Record<string, string> {
    return {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
      apikey: this.config.apiKey,
    };
  }

  async send(message: OutboundMessage): Promise<SendResult> {
    const destination = message.toWaAddress ?? message.contactId;

    if (message.template !== undefined) {
      const form = new URLSearchParams({
        source: this.config.sourceNumber,
        destination,
        template: JSON.stringify({
          id: message.template.name,
          params: [...(message.template.parameters ?? [])],
        }),
      });
      const response = await requestJson<GupshupSendResponse>({
        url: `${this.config.baseUrl}/wa/api/v1/template/msg`,
        method: 'POST',
        headers: this.headers,
        body: form.toString(),
        timeoutMs: this.config.timeoutMs,
      }, this.options);
      const id = response.body.messageId;
      return {
        providerMessageId: id ?? `gs-unknown:${Date.now()}`,
        state: id !== undefined && response.body.status === 'submitted' ? 'SENT' : 'UNKNOWN',
      };
    }

    const payload = message.buttons !== undefined && message.buttons.length > 0
      ? {
        type: 'quick_reply',
        content: {
          type: 'text',
          text: message.text.slice(0, 1024),
        },
        options: message.buttons.slice(0, 3).map((button) => ({
          type: 'text',
          title: button.title.slice(0, 20),
          postbackText: button.id.slice(0, 256),
        })),
      }
      : {
        type: 'text',
        text: message.text.slice(0, MAX_WHATSAPP_TEXT),
      };

    const form = new URLSearchParams({
      channel: 'whatsapp',
      source: this.config.sourceNumber,
      destination,
      'src.name': this.config.appName,
      message: JSON.stringify(payload),
    });

    const response = await requestJson<GupshupSendResponse>({
      url: `${this.config.baseUrl}/wa/api/v1/msg`,
      method: 'POST',
      headers: this.headers,
      body: form.toString(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);

    const id = response.body.messageId;
    return {
      providerMessageId: id ?? `gs-unknown:${Date.now()}`,
      state: id !== undefined && response.body.status === 'submitted' ? 'SENT' : 'UNKNOWN',
    };
  }

  private assertAllowedUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('MEDIA_URL_INVALID');
    }
    if (!['https:', 'http:'].includes(parsed.protocol)
        || !this.config.allowedMediaHosts.includes(parsed.hostname)) {
      throw new Error('MEDIA_HOST_NOT_ALLOWED');
    }
    return parsed;
  }

  // Gupshup inbound webhooks already deliver a signed, expiring media URL in `mediaId`.
  // Host allowlisting prevents SSRF against internal or arbitrary external targets.
  async resolve(mediaUrl: string): Promise<MediaResolution> {
    this.assertAllowedUrl(mediaUrl);
    return {
      url: mediaUrl,
      bearerToken: '',
    };
  }

  async download(resolution: MediaResolution, limits?: { readonly maxBytes: number }): Promise<MediaAsset> {
    this.assertAllowedUrl(resolution.url);
    const result = await requestBytesWithMeta({
      url: resolution.url,
      method: 'GET',
      timeoutMs: this.config.timeoutMs ?? 30_000,
    }, {
      ...this.options,
      maxBytes: limits?.maxBytes ?? 15 * 1024 * 1024,
      allowedRedirectHosts: this.config.allowedMediaHosts,
    });
    return {
      bytes: result.bytes,
      mimeType: result.contentType ?? resolution.mimeType ?? 'application/octet-stream',
    };
  }
}
