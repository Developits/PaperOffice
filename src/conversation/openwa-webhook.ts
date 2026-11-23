import { z } from 'zod';
import { verifyWebhookSignature } from '../security/signature.js';
import type { MessageType, NormalizedEvent } from './webhook.js';

export interface ExpectedOpenWaSession {
  readonly sessionId?: string;
}

export interface OpenWaNormalizationResult {
  readonly accepted: boolean;
  readonly events: readonly NormalizedEvent[];
  readonly ignoredEvent?: string;
  readonly reason?: 'INVALID_PAYLOAD' | 'WRONG_SESSION';
}

// OpenWA delivers media through its own message endpoint, not as a signed URL. The
// inbound message is identified by (chatId, messageId), so both are carried in the
// opaque media id that the pipeline stores encrypted and resolves later.
const MEDIA_ID_PREFIX = 'openwa|v1|';

export function encodeOpenWaMediaId(chatId: string, messageId: string): string {
  const chat = Buffer.from(chatId, 'utf8').toString('base64url');
  const message = Buffer.from(messageId, 'utf8').toString('base64url');
  return `${MEDIA_ID_PREFIX}${chat}|${message}`;
}

export function decodeOpenWaMediaId(mediaId: string): { chatId: string; messageId: string } | null {
  if (!mediaId.startsWith(MEDIA_ID_PREFIX)) return null;
  const parts = mediaId.slice(MEDIA_ID_PREFIX.length).split('|');
  if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) return null;
  try {
    const chatId = Buffer.from(parts[0], 'base64url').toString('utf8');
    const messageId = Buffer.from(parts[1], 'base64url').toString('utf8');
    if (chatId.length === 0 || messageId.length === 0) return null;
    return { chatId, messageId };
  } catch {
    return null;
  }
}

// Fail closed on an empty or placeholder secret, exactly like the Gupshup token check.
export function verifyOpenWaWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  const expected = secret.trim();
  if (expected.length === 0 || expected === 'replace_me') return false;
  return verifyWebhookSignature(rawBody, signatureHeader, expected);
}

const envelopeSchema = z.object({
  event: z.string().min(1),
  timestamp: z.string().nullish(),
  sessionId: z.string().min(1),
  idempotencyKey: z.string().nullish(),
  deliveryId: z.string().nullish(),
  data: z.unknown(),
}).passthrough();

const mediaSchema = z.object({
  mimetype: z.string().nullish(),
  filename: z.string().nullish(),
  data: z.string().nullish(),
  omitted: z.boolean().nullish(),
  sizeBytes: z.number().nullish(),
}).passthrough();

const messageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().nullish(),
  chatId: z.string().nullish(),
  body: z.string().nullish(),
  type: z.string().min(1),
  timestamp: z.union([z.number(), z.string()]).nullish(),
  fromMe: z.boolean().nullish(),
  isGroup: z.boolean().nullish(),
  kind: z.string().nullish(),
  isLidSender: z.boolean().nullish(),
  senderPhone: z.string().nullish(),
  media: mediaSchema.nullish(),
  button: z.object({
    id: z.string().min(1),
    text: z.string().nullish(),
  }).passthrough().nullish(),
}).passthrough();

const ackSchema = z.object({
  id: z.string().nullish(),
  messageId: z.string().min(1),
  status: z.string().min(1),
  ack: z.number().nullish(),
  chatId: z.string().nullish(),
}).passthrough();

const sessionStatusSchema = z.object({
  sessionId: z.string().nullish(),
  status: z.string().min(1),
}).passthrough();

function addressOf(message: z.infer<typeof messageSchema>): string {
  const phone = message.senderPhone?.replace(/[^\d]/g, '');
  if (phone !== undefined && phone.length > 0) return phone;
  const raw = message.chatId ?? message.from;
  // A phone-keyed JID becomes bare digits. A privacy id (@lid) is kept whole so the
  // outbound adapter can address the same chat; it never matches a digit allowlist.
  if (raw.endsWith('@c.us')) return raw.slice(0, -'@c.us'.length).replace(/[^\d]/g, '');
  return raw;
}

function isNonIndividual(message: z.infer<typeof messageSchema>, chatId: string): boolean {
  if (message.isGroup === true) return true;
  if (message.kind !== undefined && message.kind !== null
      && ['group', 'channel', 'status', 'broadcast'].includes(message.kind)) return true;
  return chatId.endsWith('@g.us') || chatId === 'status@broadcast'
    || chatId.endsWith('@broadcast') || chatId.endsWith('@newsletter');
}

function normalizeMessage(
  message: z.infer<typeof messageSchema>,
  fallbackTimestamp: string,
): NormalizedEvent | null {
  if (message.fromMe === true) return null;

  const chatId = message.chatId ?? message.from;
  if (isNonIndividual(message, chatId)) return null;

  const from = addressOf(message);
  if (from.length === 0) return null;

  const timestamp = String(message.timestamp ?? fallbackTimestamp);
  const body = message.body ?? '';
  let type: MessageType = 'unsupported';
  let text: string | undefined;
  let buttonId: string | undefined;
  let mediaId: string | undefined;
  let filename: string | undefined;
  let mimeType: string | undefined;
  let caption: string | undefined;

  if (message.type === 'text') {
    type = 'text';
    text = body;
  } else if (message.type === 'button') {
    if (message.button !== undefined && message.button !== null) {
      type = 'button';
      buttonId = message.button.id;
      text = message.button.text ?? body;
    }
  } else if ((message.type === 'image' || message.type === 'document') && message.media !== undefined
      && message.media !== null) {
    // Without a media block the gateway holds no bytes to fetch, so do not create a
    // document row that can never be staged.
    type = message.type === 'image' ? 'image' : 'document';
    mediaId = encodeOpenWaMediaId(chatId, message.id);
    mimeType = message.media.mimetype ?? undefined;
    caption = body.length > 0 ? body : undefined;
    if (type === 'document') filename = message.media.filename ?? undefined;
  }

  return {
    kind: 'message',
    messageId: message.id,
    from,
    timestamp,
    type,
    ...(text !== undefined ? { text } : {}),
    ...(buttonId !== undefined ? { buttonId } : {}),
    ...(mediaId !== undefined ? { mediaId } : {}),
    ...(filename !== undefined ? { filename } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(caption !== undefined ? { caption } : {}),
  };
}

function normalizeStatus(status: string): string | null {
  switch (status.toLowerCase()) {
    case 'sent':
    case 'delivered':
    case 'read':
    case 'failed':
      return status.toLowerCase();
    case 'pending':
      return 'pending';
    default:
      return null;
  }
}

// Normalizes OpenWA webhook envelopes into the internal NormalizedEvent contract.
// Only individual, non-echo inbound messages and outbound acknowledgements are
// surfaced; groups, status broadcasts, own-send echoes and session lifecycle
// events are acknowledged with no work so OpenWA does not retry them.
export function normalizeOpenWaWebhook(
  raw: unknown,
  expected: ExpectedOpenWaSession = {},
): OpenWaNormalizationResult {
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
  }

  const envelope = parsed.data;
  if (expected.sessionId !== undefined && expected.sessionId.length > 0
      && envelope.sessionId !== expected.sessionId) {
    return { accepted: false, events: [], reason: 'WRONG_SESSION' };
  }

  const fallbackTimestamp = envelope.timestamp ?? String(Date.now());

  if (envelope.event === 'message.received') {
    const message = messageSchema.safeParse(envelope.data);
    if (!message.success) {
      return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
    }
    const normalized = normalizeMessage(message.data, fallbackTimestamp);
    return normalized === null
      ? { accepted: true, events: [], ignoredEvent: 'NON_ACTIONABLE_MESSAGE' }
      : { accepted: true, events: [normalized] };
  }

  if (envelope.event === 'message.ack' || envelope.event === 'message.failed') {
    const ack = ackSchema.safeParse(envelope.data);
    if (!ack.success) {
      return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
    }
    const status = envelope.event === 'message.failed'
      ? 'failed'
      : normalizeStatus(ack.data.status);
    if (status === null) {
      return { accepted: true, events: [], ignoredEvent: envelope.event };
    }
    return {
      accepted: true,
      events: [{
        kind: 'status',
        statusId: ack.data.messageId,
        recipientId: ack.data.chatId ?? '',
        status,
        timestamp: fallbackTimestamp,
      }],
    };
  }

  if (envelope.event === 'session.status') {
    const session = sessionStatusSchema.safeParse(envelope.data);
    if (!session.success) {
      return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
    }
    return { accepted: true, events: [], ignoredEvent: 'session.status' };
  }

  return { accepted: true, events: [], ignoredEvent: envelope.event };
}
