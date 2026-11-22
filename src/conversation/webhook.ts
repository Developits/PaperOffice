import { z } from 'zod';

export interface ExpectedProvider {
  readonly wabaId: string;
  readonly phoneNumberId: string;
}

export type MessageType = 'text' | 'button' | 'image' | 'document' | 'unsupported';

export interface NormalizedMessage {
  readonly kind: 'message';
  readonly messageId: string;
  readonly from: string;
  readonly timestamp: string;
  readonly type: MessageType;
  readonly text?: string;
  readonly buttonId?: string;
  readonly mediaId?: string;
  readonly filename?: string;
  readonly mimeType?: string;
  readonly sha256?: string;
  readonly caption?: string;
}

export interface NormalizedStatus {
  readonly kind: 'status';
  readonly statusId: string;
  readonly recipientId: string;
  readonly status: string;
  readonly timestamp: string;
}

export type NormalizedEvent = NormalizedMessage | NormalizedStatus;

export interface NormalizationResult {
  readonly accepted: boolean;
  readonly events: readonly NormalizedEvent[];
  readonly reason?: 'INVALID_PAYLOAD' | 'WRONG_WABA' | 'WRONG_PHONE';
}

const messageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  timestamp: z.string().min(1),
  type: z.string().min(1),
  text: z.object({ body: z.string() }).optional(),
  button: z.object({ id: z.string().optional(), payload: z.string().optional(), text: z.string().optional() }).optional(),
  interactive: z.object({
    type: z.string(),
    button_reply: z.object({ id: z.string(), title: z.string().optional() }).optional(),
    list_reply: z.object({ id: z.string(), title: z.string().optional() }).optional(),
  }).optional(),
  image: z.object({
    id: z.string(),
    mime_type: z.string().optional(),
    sha256: z.string().optional(),
    caption: z.string().optional(),
  }).optional(),
  document: z.object({
    id: z.string(),
    filename: z.string().optional(),
    mime_type: z.string().optional(),
    sha256: z.string().optional(),
    caption: z.string().optional(),
  }).optional(),
});

const statusSchema = z.object({
  id: z.string().min(1),
  recipient_id: z.string().min(1),
  status: z.string().min(1),
  timestamp: z.string().min(1),
});

const envelopeSchema = z.object({
  object: z.string(),
  entry: z.array(z.object({
    id: z.string(),
    changes: z.array(z.object({
      field: z.string(),
      value: z.object({
        metadata: z.object({ phone_number_id: z.string() }),
        messages: z.array(messageSchema).optional(),
        statuses: z.array(statusSchema).optional(),
      }),
    })),
  })),
});

export function normalizeWebhook(
  payload: unknown,
  expected: ExpectedProvider,
): NormalizationResult {
  const parsed = envelopeSchema.safeParse(payload);
  if (!parsed.success || parsed.data.object !== 'whatsapp_business_account') {
    return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
  }

  const events: NormalizedEvent[] = [];
  for (const entry of parsed.data.entry) {
    if (entry.id !== expected.wabaId) return { accepted: false, events: [], reason: 'WRONG_WABA' };
    for (const change of entry.changes) {
      if (change.field !== 'messages') continue;
      if (change.value.metadata.phone_number_id !== expected.phoneNumberId) {
        return { accepted: false, events: [], reason: 'WRONG_PHONE' };
      }
      for (const message of change.value.messages ?? []) {
        let type: MessageType = 'unsupported';
        let buttonId: string | undefined;
        let text: string | undefined;
        if (message.type === 'text') {
          type = 'text';
          text = message.text?.body;
        } else if (message.type === 'button') {
          type = 'button';
          buttonId = message.button?.id ?? message.button?.payload;
          text = message.button?.text;
        } else if (message.type === 'interactive') {
          const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
          if (reply) {
            type = 'button';
            buttonId = reply.id;
            text = reply.title;
          }
        } else if (message.type === 'image') {
          type = 'image';
        } else if (message.type === 'document') {
          type = 'document';
        }
        events.push({
          kind: 'message',
          messageId: message.id,
          from: message.from,
          timestamp: message.timestamp,
          type,
          ...(text !== undefined ? { text } : {}),
          ...(buttonId !== undefined ? { buttonId } : {}),
          ...(type === 'image' && message.image ? {
            mediaId: message.image.id,
            ...(message.image.mime_type ? { mimeType: message.image.mime_type } : {}),
            ...(message.image.sha256 ? { sha256: message.image.sha256 } : {}),
            ...(message.image.caption ? { caption: message.image.caption } : {}),
          } : {}),
          ...(type === 'document' && message.document ? {
            mediaId: message.document.id,
            ...(message.document.filename ? { filename: message.document.filename } : {}),
            ...(message.document.mime_type ? { mimeType: message.document.mime_type } : {}),
            ...(message.document.sha256 ? { sha256: message.document.sha256 } : {}),
            ...(message.document.caption ? { caption: message.document.caption } : {}),
          } : {}),
        });
      }
      for (const status of change.value.statuses ?? []) {
        events.push({
          kind: 'status',
          statusId: status.id,
          recipientId: status.recipient_id,
          status: status.status,
          timestamp: status.timestamp,
        });
      }
    }
  }
  return { accepted: true, events };
}
