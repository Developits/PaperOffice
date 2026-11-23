import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decodeOpenWaMediaId, encodeOpenWaMediaId, normalizeOpenWaWebhook,
  verifyOpenWaWebhookSignature,
} from '../../src/conversation/openwa-webhook.js';

const SESSION = 'session-1';

function envelope(event: string, data: unknown): Record<string, unknown> {
  return {
    event,
    timestamp: '2026-11-22T10:00:00.000Z',
    sessionId: SESSION,
    idempotencyKey: 'idem-1',
    deliveryId: 'delivery-1',
    data,
  };
}

function inbound(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'true_8801700001111@c.us_3EB0ABC',
    from: '8801700001111@c.us',
    to: '8801700009999@c.us',
    chatId: '8801700001111@c.us',
    body: 'START',
    type: 'text',
    timestamp: 1_700_000_010,
    fromMe: false,
    isGroup: false,
    kind: 'individual',
    ...overrides,
  };
}

describe('OpenWA webhook signature and normalization', () => {
  it('verifies the sha256 HMAC and fails closed on empty or placeholder secrets', () => {
    const body = Buffer.from('{"event":"message.received"}');
    const signature = `sha256=${createHmac('sha256', 'hook-secret').update(body).digest('hex')}`;
    expect(verifyOpenWaWebhookSignature(body, signature, 'hook-secret')).toBe(true);
    expect(verifyOpenWaWebhookSignature(body, signature, 'wrong-secret')).toBe(false);
    expect(verifyOpenWaWebhookSignature(body, undefined, 'hook-secret')).toBe(false);
    expect(verifyOpenWaWebhookSignature(body, signature, '')).toBe(false);
    expect(verifyOpenWaWebhookSignature(body, signature, 'replace_me')).toBe(false);
  });

  it('normalizes a text message and strips the @c.us suffix', () => {
    const result = normalizeOpenWaWebhook(envelope('message.received', inbound()), {
      sessionId: SESSION,
    });
    expect(result.accepted).toBe(true);
    expect(result.events[0]).toMatchObject({
      kind: 'message',
      messageId: 'true_8801700001111@c.us_3EB0ABC',
      from: '8801700001111',
      type: 'text',
      text: 'START',
      timestamp: '1700000010',
    });
  });

  it('normalizes an image with a fetchable OpenWA media id', () => {
    const result = normalizeOpenWaWebhook(envelope('message.received', inbound({
      type: 'image',
      body: 'passport bio',
      media: { mimetype: 'image/jpeg', omitted: true, sizeBytes: 4096 },
    })), { sessionId: SESSION });
    const event = result.events[0];
    expect(event).toMatchObject({
      kind: 'message',
      type: 'image',
      mimeType: 'image/jpeg',
      caption: 'passport bio',
    });
    if (event?.kind !== 'message' || event.mediaId === undefined) throw new Error('missing media');
    expect(decodeOpenWaMediaId(event.mediaId)).toEqual({
      chatId: '8801700001111@c.us',
      messageId: 'true_8801700001111@c.us_3EB0ABC',
    });
  });

  it('normalizes a document and keeps its filename', () => {
    const result = normalizeOpenWaWebhook(envelope('message.received', inbound({
      type: 'document',
      body: '',
      media: { mimetype: 'application/pdf', filename: 'hsc.pdf' },
    })), { sessionId: SESSION });
    expect(result.events[0]).toMatchObject({
      kind: 'message', type: 'document', filename: 'hsc.pdf', mimeType: 'application/pdf',
    });
  });

  it('normalizes a tapped button', () => {
    const result = normalizeOpenWaWebhook(envelope('message.received', inbound({
      type: 'button',
      body: 'Confirm',
      button: { id: 'CONFIRM', text: 'Confirm' },
    })), { sessionId: SESSION });
    expect(result.events[0]).toMatchObject({
      kind: 'message', type: 'button', buttonId: 'CONFIRM', text: 'Confirm',
    });
  });

  it('ignores group, broadcast, status and own-send echoes without failing', () => {
    for (const data of [
      inbound({ isGroup: true, chatId: '123@g.us', from: '123@g.us' }),
      inbound({ kind: 'status', chatId: 'status@broadcast', from: 'status@broadcast' }),
      inbound({ kind: 'channel', chatId: '123@newsletter' }),
      inbound({ fromMe: true }),
    ]) {
      const result = normalizeOpenWaWebhook(envelope('message.received', data), {
        sessionId: SESSION,
      });
      expect(result.accepted).toBe(true);
      expect(result.events).toEqual([]);
      expect(result.ignoredEvent).toBe('NON_ACTIONABLE_MESSAGE');
    }
  });

  it('normalizes delivery acknowledgements and failures', () => {
    const ack = normalizeOpenWaWebhook(envelope('message.ack', {
      messageId: 'true_8801700001111@c.us_3EB0ABC', status: 'delivered',
    }), { sessionId: SESSION });
    expect(ack.events[0]).toMatchObject({
      kind: 'status', statusId: 'true_8801700001111@c.us_3EB0ABC', status: 'delivered',
    });

    const failed = normalizeOpenWaWebhook(envelope('message.failed', {
      messageId: 'true_8801700001111@c.us_3EB0ABC', status: 'failed',
    }), { sessionId: SESSION });
    expect(failed.events[0]).toMatchObject({ kind: 'status', status: 'failed' });
  });

  it('rejects a different session and malformed payloads', () => {
    expect(normalizeOpenWaWebhook(envelope('message.received', inbound()), {
      sessionId: 'other-session',
    })).toMatchObject({ accepted: false, reason: 'WRONG_SESSION' });

    expect(normalizeOpenWaWebhook({ event: 'message.received' }, {
      sessionId: SESSION,
    })).toMatchObject({ accepted: false, reason: 'INVALID_PAYLOAD' });

    expect(normalizeOpenWaWebhook(envelope('message.received', { id: '' }), {
      sessionId: SESSION,
    })).toMatchObject({ accepted: false, reason: 'INVALID_PAYLOAD' });
  });

  it('acknowledges unrelated events without work', () => {
    const result = normalizeOpenWaWebhook(envelope('session.status', {
      sessionId: SESSION, status: 'ready',
    }), { sessionId: SESSION });
    expect(result.accepted).toBe(true);
    expect(result.events).toEqual([]);
    expect(result.ignoredEvent).toBe('session.status');
  });

  it('round-trips and rejects malformed media ids', () => {
    const id = encodeOpenWaMediaId('8801700001111@c.us', 'msg-1');
    expect(decodeOpenWaMediaId(id)).toEqual({
      chatId: '8801700001111@c.us', messageId: 'msg-1',
    });
    expect(decodeOpenWaMediaId('https://example.com/media')).toBeNull();
    expect(decodeOpenWaMediaId('openwa|v1|only-one-part')).toBeNull();
    expect(decodeOpenWaMediaId('openwa|v1||')).toBeNull();
  });
});
