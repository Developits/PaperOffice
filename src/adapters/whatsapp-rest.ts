import { requestJson, type RetryOptions } from './http.js';
import type { OutboundMessage, SendResult, WhatsAppGateway } from './whatsapp.js';

export interface MetaConfig {
  readonly baseUrl: string;
  readonly graphVersion: string;
  readonly phoneNumberId: string;
  readonly accessToken: string;
  readonly timeoutMs?: number;
}

interface MessagesResponse {
  messages?: Array<{ id?: string }>;
}

const MAX_WHATSAPP_TEXT = 4096;

export class MetaWhatsappGateway implements WhatsAppGateway {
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
}
