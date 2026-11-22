import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { MessageType, NormalizedEvent } from './webhook.js';

export interface ExpectedGupshupApp {
  readonly appName?: string;
}

export interface GupshupNormalizationResult {
  readonly accepted: boolean;
  readonly events: readonly NormalizedEvent[];
  readonly ignoredEventType?: string;
  readonly reason?: 'INVALID_PAYLOAD' | 'WRONG_APP';
}

// Constant-time validation for shared webhook token passed via
// `x-gupshup-webhook-token` header (preferred) or `?token=...` query parameter.
// Fails closed if expectedToken is empty or still set to the placeholder `replace_me`.
export function verifyGupshupWebhookToken(
  expectedToken: string,
  suppliedQueryToken: string | undefined,
  suppliedHeaderToken: string | undefined,
): boolean {
  const expected = expectedToken.trim();
  if (expected.length === 0 || expected === 'replace_me') return false;
  const supplied = suppliedHeaderToken ?? suppliedQueryToken ?? '';
  if (supplied.length === 0) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(supplied, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

const innerPayloadSchema = z.object({
  text: z.string().nullish(),
  title: z.string().nullish(),
  id: z.union([z.string(), z.number()]).nullish(),
  postbackText: z.string().nullish(),
  url: z.string().nullish(),
  contentType: z.string().nullish(),
  caption: z.string().nullish(),
  name: z.string().nullish(),
}).passthrough();

const messagePayloadSchema = z.object({
  id: z.union([z.string().min(1), z.number()]),
  source: z.union([z.string().min(1), z.number()]).nullish(),
  type: z.string().min(1),
  payload: innerPayloadSchema.nullish(),
  sender: z.object({
    phone: z.union([z.string().min(1), z.number()]).nullish(),
    name: z.string().nullish(),
  }).passthrough().nullish(),
}).passthrough();

const messageEventPayloadSchema = z.object({
  id: z.union([z.string().min(1), z.number()]),
  gsId: z.string().min(1).nullish(),
  type: z.string().min(1),
  destination: z.union([z.string(), z.number()]).nullish(),
}).passthrough();

const envelopeSchema = z.object({
  app: z.string().nullish(),
  timestamp: z.union([z.number(), z.string()]).nullish(),
  version: z.union([z.number(), z.string()]).nullish(),
  type: z.string().min(1),
  payload: z.unknown().optional(),
}).passthrough();

// Normalizes Gupshup WhatsApp v2 webhooks (`message`, `message-event`,
// `user-event`, `billing-event`) into the same internal NormalizedEvent contract.
export function normalizeGupshupWebhook(
  raw: unknown,
  expected: ExpectedGupshupApp = {},
): GupshupNormalizationResult {
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
  }

  const envelope = parsed.data;
  if (expected.appName !== undefined && expected.appName.length > 0
      && typeof envelope.app === 'string' && envelope.app.length > 0
      && envelope.app !== expected.appName) {
    return { accepted: false, events: [], reason: 'WRONG_APP' };
  }

  const timestamp = envelope.timestamp !== undefined && envelope.timestamp !== null
    ? String(envelope.timestamp)
    : String(Date.now());

  if (envelope.type === 'message') {
    const msgParsed = messagePayloadSchema.safeParse(envelope.payload);
    if (!msgParsed.success) {
      return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
    }
    const msg = msgParsed.data;
    const rawFrom = msg.source ?? msg.sender?.phone;
    const from = rawFrom !== undefined && rawFrom !== null ? String(rawFrom) : '';
    if (from.length === 0) {
      return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
    }
    const inner = msg.payload ?? {};

    let type: MessageType = 'unsupported';
    let text: string | undefined;
    let buttonId: string | undefined;
    let mediaId: string | undefined;
    let filename: string | undefined;
    let mimeType: string | undefined;
    let caption: string | undefined;

    if (msg.type === 'text') {
      type = 'text';
      text = inner.text ?? '';
    } else if (msg.type === 'button_reply' || msg.type === 'list_reply' || msg.type === 'quick_reply') {
      type = 'button';
      const rawBtn = inner.postbackText ?? inner.id ?? inner.text ?? inner.title;
      buttonId = rawBtn !== undefined && rawBtn !== null ? String(rawBtn) : undefined;
      text = inner.text ?? inner.title ?? undefined;
    } else if (msg.type === 'image') {
      type = 'image';
      mediaId = inner.url ?? undefined;
      mimeType = inner.contentType ?? undefined;
      caption = inner.caption ?? undefined;
    } else if (msg.type === 'file' || msg.type === 'document') {
      type = 'document';
      mediaId = inner.url ?? undefined;
      filename = inner.name ?? undefined;
      mimeType = inner.contentType ?? undefined;
      caption = inner.caption ?? undefined;
    }

    return {
      accepted: true,
      events: [{
        kind: 'message',
        messageId: String(msg.id),
        from,
        timestamp,
        type,
        ...(text !== undefined ? { text } : {}),
        ...(buttonId !== undefined ? { buttonId } : {}),
        ...(mediaId !== undefined ? { mediaId } : {}),
        ...(filename !== undefined ? { filename } : {}),
        ...(mimeType !== undefined ? { mimeType } : {}),
        ...(caption !== undefined ? { caption } : {}),
      }],
    };
  }

  if (envelope.type === 'message-event') {
    const evtParsed = messageEventPayloadSchema.safeParse(envelope.payload);
    if (!evtParsed.success) {
      return { accepted: false, events: [], reason: 'INVALID_PAYLOAD' };
    }
    const evt = evtParsed.data;
    // Gupshup uses `gsId` on delivered/read/sent to correlate back to `messageId`
    // returned by POST /wa/api/v1/msg; `id` holds gsId on enqueued/failed.
    return {
      accepted: true,
      events: [{
        kind: 'status',
        statusId: evt.gsId ?? String(evt.id),
        recipientId: evt.destination !== undefined && evt.destination !== null ? String(evt.destination) : '',
        status: evt.type,
        timestamp,
      }],
    };
  }

  // Acknowledge Gupshup lifecycle probes (`user-event`, `billing-event`, `sandbox-start`, etc.) cleanly.
  return {
    accepted: true,
    events: [],
    ignoredEventType: envelope.type,
  };
}
