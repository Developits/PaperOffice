import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhookSignature } from '../../src/security/signature.js';
import { normalizeWebhook } from '../../src/conversation/webhook.js';

const secret = 'synthetic-app-secret';
const expected = { wabaId: 'waba-1', phoneNumberId: 'phone-1' };

function signed(body: string, override?: string): string {
  const digest = createHmac('sha256', secret).update(Buffer.from(body, 'utf8')).digest('hex');
  return `sha256=${override ?? digest}`;
}

function payload(overrides: Record<string, unknown> = {}): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'waba-1',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '000', phone_number_id: 'phone-1' },
          contacts: [{ wa_id: 'contact-1', profile: { name: 'Synthetic' } }],
          messages: [{ id: 'wamid.1', from: 'contact-1', timestamp: '1700000000', type: 'text', text: { body: 'START' } }],
          statuses: [],
        },
      }],
    }],
    ...overrides,
  };
}

describe('webhook signature verification', () => {
  it.each(['', '   ', 'replace_me', ' replace_me '])('rejects unconfigured secret %j even with its matching HMAC', (invalidSecret) => {
    const body = Buffer.from('{}');
    const signature = `sha256=${createHmac('sha256', invalidSecret).update(body).digest('hex')}`;
    expect(verifyWebhookSignature(body, signature, invalidSecret)).toBe(false);
  });
  it('accepts a correct HMAC over the exact raw bytes', () => {
    const body = JSON.stringify(payload());
    expect(verifyWebhookSignature(Buffer.from(body), signed(body), secret)).toBe(true);
  });

  it('rejects missing, malformed, wrong-algorithm and wrong-secret headers', () => {
    const body = JSON.stringify(payload());
    expect(verifyWebhookSignature(Buffer.from(body), undefined, secret)).toBe(false);
    expect(verifyWebhookSignature(Buffer.from(body), 'sha1=abc', secret)).toBe(false);
    expect(verifyWebhookSignature(Buffer.from(body), signed(body, 'a'.repeat(64)), secret)).toBe(false);
    expect(verifyWebhookSignature(Buffer.from(body), 'sha256=zz', secret)).toBe(false);
  });

  it('rejects a body altered after signing', () => {
    const body = JSON.stringify(payload());
    expect(verifyWebhookSignature(Buffer.from(`${body} `), signed(body), secret)).toBe(false);
  });
});

describe('webhook normalisation', () => {
  it('normalises text, button, media and status events from a batch', () => {
    const value = {
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: 'phone-1' },
      messages: [
        { id: 'm1', from: 'c1', timestamp: '1700000000', type: 'text', text: { body: 'STATUS' } },
        { id: 'm2', from: 'c1', timestamp: '1700000001', type: 'button', button: { id: 'CONFIRM_X' } },
        { id: 'm3', from: 'c1', timestamp: '1700000002', type: 'image', image: { id: 'media-1' } },
      ],
      statuses: [{ id: 'wamid.1', recipient_id: 'c1', status: 'delivered', timestamp: '1700000003' }],
    };
    const result = normalizeWebhook({
      object: 'whatsapp_business_account',
      entry: [{ id: 'waba-1', changes: [{ field: 'messages', value }] }],
    }, expected);
    expect(result.accepted).toBe(true);
    expect(result.events.map((e) => e.kind)).toEqual(['message', 'message', 'message', 'status']);
    expect(result.events[0]).toMatchObject({ messageId: 'm1', text: 'STATUS', type: 'text' });
    expect(result.events[1]).toMatchObject({ buttonId: 'CONFIRM_X' });
    expect(result.events[2]).toMatchObject({ mediaId: 'media-1', type: 'image' });
    expect(result.events[3]).toMatchObject({ status: 'delivered' });
  });

  it('rejects wrong WABA, wrong phone, wrong object and malformed payloads', () => {
    const wrongWaba = payload();
    (wrongWaba as { entry: Array<{ id: string }> }).entry[0]!.id = 'other-waba';
    expect(normalizeWebhook(wrongWaba, expected).accepted).toBe(false);

    const wrongPhone = payload();
    const changes = (wrongPhone as { entry: Array<{ changes: Array<{ value: { metadata: { phone_number_id: string } } }> }> }).entry[0]!.changes[0]!;
    changes.value.metadata.phone_number_id = 'other-phone';
    expect(normalizeWebhook(wrongPhone, expected).accepted).toBe(false);

    expect(normalizeWebhook({ object: 'page', entry: [] }, expected).accepted).toBe(false);
    expect(normalizeWebhook(null, expected).accepted).toBe(false);
  });

  it('keeps unsupported message types as explicit events rather than dropping them', () => {
    const result = normalizeWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'waba-1',
        changes: [{ field: 'messages', value: {
          metadata: { phone_number_id: 'phone-1' },
          messages: [{ id: 'm9', from: 'c1', timestamp: '1700000000', type: 'location' }],
        } }],
      }],
    }, expected);
    expect(result.events[0]).toMatchObject({ type: 'unsupported', messageId: 'm9' });
  });
});
