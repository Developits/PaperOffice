import { describe, expect, it } from 'vitest';
import {
  normalizeGupshupWebhook, verifyGupshupWebhookToken,
} from '../../src/conversation/gupshup-webhook.js';

describe('Gupshup v2 webhook normalization and token check', () => {
  it('fails closed on empty or placeholder token and validates in constant time via header or query', () => {
    expect(verifyGupshupWebhookToken('', undefined, undefined)).toBe(false);
    expect(verifyGupshupWebhookToken('', 'any', 'any')).toBe(false);
    expect(verifyGupshupWebhookToken('replace_me', 'replace_me', 'replace_me')).toBe(false);
    expect(verifyGupshupWebhookToken('sec-123', 'sec-123', undefined)).toBe(true);
    expect(verifyGupshupWebhookToken('sec-123', undefined, 'sec-123')).toBe(true);
    expect(verifyGupshupWebhookToken('sec-123', 'wrong', undefined)).toBe(false);
    expect(verifyGupshupWebhookToken('sec-123', undefined, undefined)).toBe(false);
  });

  it('normalizes text, image, file and interactive button_reply messages', () => {
    const text = normalizeGupshupWebhook({
      app: 'PaperOffice',
      timestamp: 1718003620000,
      version: 2,
      type: 'message',
      payload: {
        id: 'gs-msg-1',
        source: '8801700001111',
        type: 'text',
        payload: { text: 'START' },
      },
    }, { appName: 'PaperOffice' });
    expect(text.accepted).toBe(true);
    expect(text.events[0]).toMatchObject({
      kind: 'message', messageId: 'gs-msg-1', from: '8801700001111', type: 'text', text: 'START',
    });

    const image = normalizeGupshupWebhook({
      app: 'PaperOffice',
      timestamp: 1718003620228,
      version: 2,
      type: 'message',
      payload: {
        id: 'gs-msg-2',
        source: '8801700001111',
        type: 'image',
        payload: {
          caption: 'Passport bio page',
          url: 'https://filemanager.gupshup.io/wa/media/123',
          contentType: 'image/jpeg',
        },
      },
    }, { appName: 'PaperOffice' });
    expect(image.events[0]).toMatchObject({
      type: 'image',
      mediaId: 'https://filemanager.gupshup.io/wa/media/123',
      mimeType: 'image/jpeg',
      caption: 'Passport bio page',
    });

    const file = normalizeGupshupWebhook({
      app: 'PaperOffice',
      timestamp: 1718003751120,
      version: 2,
      type: 'message',
      payload: {
        id: 'gs-msg-3',
        source: '8801700001111',
        type: 'file',
        payload: {
          name: 'hsc.pdf',
          url: 'https://filemanager.gupshup.io/fm/wamedia/abc/hsc.pdf',
          contentType: 'application/pdf',
        },
      },
    }, { appName: 'PaperOffice' });
    expect(file.events[0]).toMatchObject({
      type: 'document',
      filename: 'hsc.pdf',
      mediaId: 'https://filemanager.gupshup.io/fm/wamedia/abc/hsc.pdf',
      mimeType: 'application/pdf',
    });

    const button = normalizeGupshupWebhook({
      app: 'PaperOffice',
      timestamp: 1718004123456,
      version: 2,
      type: 'message',
      payload: {
        id: 'gs-msg-4',
        source: '8801700001111',
        type: 'button_reply',
        payload: { id: 'CONFIRM A1B2C3D4', text: 'Confirm' },
      },
    }, { appName: 'PaperOffice' });
    expect(button.events[0]).toMatchObject({
      type: 'button', buttonId: 'CONFIRM A1B2C3D4', text: 'Confirm',
    });
  });

  it('correlates message-event DLRs using gsId and acknowledges sandbox user-event probes', () => {
    const dlr = normalizeGupshupWebhook({
      app: 'PaperOffice',
      timestamp: 1718005000000,
      version: 2,
      type: 'message-event',
      payload: {
        id: 'wamid.xyz',
        gsId: 'ee4a68a0-1203-4c85-8dc3-49d0b3226a35',
        type: 'delivered',
        destination: '8801700001111',
      },
    }, { appName: 'PaperOffice' });
    expect(dlr.accepted).toBe(true);
    expect(dlr.events[0]).toMatchObject({
      kind: 'status',
      statusId: 'ee4a68a0-1203-4c85-8dc3-49d0b3226a35',
      status: 'delivered',
    });

    const probe = normalizeGupshupWebhook({
      app: 'PaperOffice',
      timestamp: 1718005001000,
      version: 2,
      type: 'user-event',
      payload: { phone: '8801700001111', type: 'sandbox-start' },
    }, { appName: 'PaperOffice' });
    expect(probe).toMatchObject({ accepted: true, events: [], ignoredEventType: 'user-event' });
  });

  it('rejects wrong app name and malformed payloads', () => {
    expect(normalizeGupshupWebhook({
      app: 'WrongApp', type: 'message', payload: { id: '1', source: '123', type: 'text', payload: { text: 'hi' } },
    }, { appName: 'PaperOffice' })).toMatchObject({ accepted: false, reason: 'WRONG_APP' });

    expect(normalizeGupshupWebhook({ notAnEvent: true })).toMatchObject({
      accepted: false, reason: 'INVALID_PAYLOAD',
    });
  });
});
