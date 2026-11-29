import { describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { createApp } from '../../src/app.js';
import * as messages from '../../src/conversation/messages.js';
import { loadConfig } from '../../src/config.js';
import { normalizeOpenWaWebhook } from '../../src/conversation/openwa-webhook.js';

const bindings = { '900001@lid': '15550000001' };
const message = { id: 'synthetic', from: '900001@lid', chatId: '900001@lid', type: 'chat', body: 'HELP' };
const event = (m: Record<string, unknown> = message) => ({ event: 'message.received', sessionId: 's', payload: { message: m } });

describe('operator supplied provider-verified phone/LID bindings', () => {
  it('wires secure configuration into the authenticated production webhook', async () => {
    const handler = vi.spyOn(messages, 'handleInboundMessage').mockResolvedValue({ accepted: false, kind: 'IGNORED', contactId: '', applicationId: null });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const config = loadConfig({ DATABASE_URL: 'postgresql://synthetic/test', OPENWA_SESSION_ID: 's',
        LIVE_PILOT_WA_ALLOWLIST: '15550000001', OPENWA_WEBHOOK_SECRET: 'synthetic',
        OPENWA_VERIFIED_LID_BINDINGS: JSON.stringify(bindings) });
      const app = createApp({ config, pool: {} as Pool, waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [] });
      const body = JSON.stringify(event());
      const signature = `sha256=${createHmac('sha256', 'synthetic').update(body).digest('hex')}`;
      expect((await app.request('/webhooks/openwa', { method: 'POST', body, headers: { 'x-openwa-signature': signature } })).status).toBe(200);
      expect(handler).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ from: '15550000001' }));
    } finally { handler.mockRestore(); log.mockRestore(); }
  });
  it('loads validated bindings from secure operator configuration', () => {
    expect(loadConfig({ DATABASE_URL: 'postgresql://synthetic/test', OPENWA_SESSION_ID: 's',
      LIVE_PILOT_WA_ALLOWLIST: '15550000001', OPENWA_VERIFIED_LID_BINDINGS: JSON.stringify(bindings),
    }).OPENWA_VERIFIED_LID_BINDINGS).toEqual(bindings);
  });
  it.each([
    { OPENWA_SESSION_ID: '' },
    { LIVE_PILOT_WA_ALLOWLIST: '' },
    { LIVE_PILOT_WA_ALLOWLIST: '15550000002' },
  ])('rejects bindings outside the pinned session and phone allowlist %j', (override) => {
    expect(() => loadConfig({ DATABASE_URL: 'postgresql://synthetic/test', OPENWA_SESSION_ID: 's',
      LIVE_PILOT_WA_ALLOWLIST: '15550000001', OPENWA_VERIFIED_LID_BINDINGS: JSON.stringify(bindings), ...override,
    })).toThrow();
  });
  it('rejects conflicting LIDs even when one resolves to an approved phone', () => {
    expect(normalizeOpenWaWebhook(event({ ...message, chatId: '900002@lid' }), {
      strictPhoneIdentity: true, sessionId: 's', verifiedLidBindings: bindings,
    }).events).toHaveLength(0);
  });
  it.each(['not-json', '[]', '{"not-a-lid":"15550000001"}', '{"900001@lid":"ERR_NOT_FOUND"}'])('rejects malformed binding configuration %s', (value) => {
    expect(() => loadConfig({ DATABASE_URL: 'postgresql://synthetic/test', OPENWA_SESSION_ID: 's', LIVE_PILOT_WA_ALLOWLIST: '15550000001', OPENWA_VERIFIED_LID_BINDINGS: value })).toThrow();
  });
  it('does not trust vCard claims or unknown LIDs', () => {
    const claimed = { ...message, from: '900002@lid', chatId: '900002@lid', type: 'vcard', body: 'BEGIN:VCARD\\nTEL;waid=15550000001:15550000001\\nEND:VCARD' };
    expect(normalizeOpenWaWebhook(event(claimed), { strictPhoneIdentity: true, sessionId: 's', verifiedLidBindings: bindings }).events).toHaveLength(0);
    expect(normalizeOpenWaWebhook(event(), { strictPhoneIdentity: true, sessionId: 's' }).events).toHaveLength(0);
    expect(normalizeOpenWaWebhook(event(), { strictPhoneIdentity: true, sessionId: 'other', verifiedLidBindings: bindings }).reason).toBe('WRONG_SESSION');
    expect(normalizeOpenWaWebhook(event({ ...message, senderPhone: '15550000002' }), { strictPhoneIdentity: true, sessionId: 's', verifiedLidBindings: bindings }).events).toHaveLength(0);
  });
  it('normalizes a provider-verified LID without deriving identity from message content', () => {
    const result = normalizeOpenWaWebhook(event(), { strictPhoneIdentity: true, sessionId: 's', verifiedLidBindings: bindings });
    expect(result.events[0]).toMatchObject({ kind: 'message', from: '15550000001' });
  });
});
