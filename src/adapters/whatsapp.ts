export interface InteractiveButton {
  readonly id: string;
  readonly title: string;
}

export interface TemplateSpec {
  readonly name: string;
  readonly languageCode: 'en' | 'bn';
  readonly parameters?: readonly string[];
}

export interface OutboundMessage {
  readonly recipientRole: 'STUDENT' | 'ADMIN';
  readonly contactId: string;
  readonly toWaAddress?: string;
  readonly kind: string;
  readonly text: string;
  readonly buttons?: readonly InteractiveButton[];
  readonly template?: TemplateSpec;
}

export interface SendResult {
  readonly providerMessageId: string;
  readonly state: 'SENT' | 'UNKNOWN';
}

export interface WhatsAppGateway {
  send(message: OutboundMessage): Promise<SendResult>;
}

// Local provider fake. No real Meta credentials or network calls are used.
export class RecordingWhatsappGateway implements WhatsAppGateway {
  readonly sent: OutboundMessage[] = [];
  readonly delivery = new Map<string, 'SENT' | 'UNKNOWN'>();
  outcome: 'SENT' | 'UNKNOWN' | 'THROW' = 'SENT';

  async send(message: OutboundMessage): Promise<SendResult> {
    if (this.outcome === 'THROW') throw new Error('PROVIDER_UNAVAILABLE');
    this.sent.push(message);
    const providerMessageId = `wa-mock:${this.sent.length}:${message.kind}`;
    const state = this.outcome === 'UNKNOWN' ? 'UNKNOWN' : 'SENT';
    this.delivery.set(providerMessageId, state);
    return { providerMessageId, state };
  }
}
