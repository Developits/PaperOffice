import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';

import { normalizeOpenWaWebhook } from '../../src/conversation/openwa-webhook.js';
import { createApp } from '../../src/app.js';
import { createHmac } from 'node:crypto';
import { applyProviderStatus, dispatchOutbox } from '../../src/jobs/outbox.js';
import { encryptField } from '../../src/security/encryption.js';
import { pilotRecipientAllowed } from '../../src/security/live-pilot.js';

const base = { DATABASE_URL: 'postgresql://synthetic/test' };
describe('live pilot configuration and inbound admission', () => {
  it.each([null, '{}', ''])('denies status reconciliation with missing or corrupt stored address %j', async (cipher) => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'existing', cipher_wa_address: cipher }] });
    expect(await applyProviderStatus({ query } as unknown as Pool, 'outgoing', 'failed', {
      fieldKey: Buffer.alloc(32), livePilotWaAllowlist: '15550000001',
    })).toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toMatch(/^SELECT/);
  });
  it('does not restrict status reconciliation for an empty allowlist', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1 });
    expect(await applyProviderStatus({ query } as unknown as Pool, 'outgoing', 'failed', {
      fieldKey: Buffer.alloc(32), livePilotWaAllowlist: '',
    })).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toContain("state='RETRY'");
  });

  it('never logs arbitrary Gupshup delivery status text', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const target = createApp({ config: loadConfig({ ...base, WHATSAPP_PROVIDER: 'gupshup', LIVE_PILOT_WA_ALLOWLIST: '15550000001', GUPSHUP_WEBHOOK_TOKEN: 'synthetic' }),
        pool: {} as Pool, waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [] });
      await target.request('/webhooks/gupshup', { method: 'POST', body: JSON.stringify({ type: 'message-event',
        payload: { id: 'synthetic', type: 'private-identifier' } }), headers: { 'x-gupshup-webhook-token': 'synthetic' } });
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-identifier');
    } finally { log.mockRestore(); }
  });
  it('never logs attacker-controlled OpenWA event names in pilot mode', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const target = createApp({ config: loadConfig({ ...base, LIVE_PILOT_WA_ALLOWLIST: '15550000001', OPENWA_WEBHOOK_SECRET: 'synthetic' }),
        pool: {} as Pool, waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [] });
      const body = JSON.stringify({ event: 'private-identifier', sessionId: 's', data: {} });
      await target.request('/webhooks/openwa', { method: 'POST', body, headers: {
        'x-openwa-signature': `sha256=${createHmac('sha256', 'synthetic').update(body).digest('hex')}`,
      } });
      expect(JSON.stringify(log.mock.calls)).not.toContain('private-identifier');
    } finally { log.mockRestore(); }
  });
  it.each([
    { from: '+15550000001' },
    { from: '15550000001@s.whatsapp.net', chatId: '15550000001@s.whatsapp.net' },
    { from: '900001@lid', chatId: '900001@lid', senderPhone: '+15550000001' },
  ])('preserves explicitly resolved OpenWA phone identity', (identity) => {
    const normalized = normalizeOpenWaWebhook({ event: 'message.received', sessionId: 's', data: {
      id: 'synthetic', type: 'text', ...identity,
    } }, { strictPhoneIdentity: true });
    expect(normalized.events[0]).toMatchObject({ kind: 'message', from: '15550000001' });
  });
  it.each([
    { from: '15550000002@c.us', chatId: '15550000002@c.us', senderPhone: '1555-0000001' },
    { from: '15550000002@c.us', chatId: '15550000001@c.us' },
    { from: '15550000002@c.us', senderPhone: '15550000001' },
  ])('does not promote malformed or conflicting OpenWA identity to an allowed sender', (identity) => {
    const normalized = normalizeOpenWaWebhook({ event: 'message.received', sessionId: 's', data: {
      id: 'synthetic', type: 'text', body: 'HELP', ...identity,
    } }, { strictPhoneIdentity: true });
    expect(normalized.events).toHaveLength(0);
  });
  it.each(['meta', 'gupshup', 'openwa'] as const)('checks stored recipient before reconciling authenticated %s statuses and denies non-pilot messages', async (provider) => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: 'existing', cipher_wa_address: encryptField('15550000002', Buffer.alloc(32), 1) }], rowCount: 1 }); const connect = vi.fn();
    const target = createApp({ config: loadConfig({ ...base, WHATSAPP_PROVIDER: provider,
      LIVE_PILOT_WA_ALLOWLIST: '15550000001', META_WABA_ID: 'waba', META_PHONE_NUMBER_ID: 'phone', META_APP_SECRET: 'synthetic',
      GUPSHUP_WEBHOOK_TOKEN: 'synthetic', OPENWA_WEBHOOK_SECRET: 'synthetic', OPENWA_SESSION_ID: 's' }),
      pool: { query, connect } as unknown as Pool, waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [] });
    for (const status of [false, true]) {
      const payload = provider === 'openwa'
        ? { event: status ? 'message.ack' : 'message.received', sessionId: 's', data: status
          ? { messageId: 'outgoing', status: 'delivered' }
          : { id: 'incoming', from: '15550000002@c.us', type: 'text', body: 'private' } }
        : provider === 'gupshup'
          ? { type: status ? 'message-event' : 'message', payload: status
            ? { id: 'outgoing', type: 'delivered' }
            : { id: 'incoming', source: '15550000002', type: 'text', payload: { text: 'private' } } }
          : { object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field: 'messages', value: {
            metadata: { phone_number_id: 'phone' }, ...(status
              ? { statuses: [{ id: 'outgoing', recipient_id: '15550000002', status: 'delivered', timestamp: '1' }] }
              : { messages: [{ id: 'incoming', from: '15550000002', type: 'text', timestamp: '1', text: { body: 'private' } }] }),
          } }] }] };
      const body = JSON.stringify(payload);
      const digest = `sha256=${createHmac('sha256', 'synthetic').update(body).digest('hex')}`;
      const paths = { meta: '/webhooks/whatsapp', gupshup: '/webhooks/gupshup', openwa: '/webhooks/openwa' };
      const response = await target.request(paths[provider], { method: 'POST', body, headers: {
        'x-hub-signature-256': digest, 'x-openwa-signature': digest, 'x-gupshup-webhook-token': 'synthetic',
      } });
      expect(response.status).toBe(200); expect(await response.text()).toBe('');
      expect(connect).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledTimes(status ? 1 : 0);
      if (status) expect(query.mock.calls[0]?.[0]).toMatch(/^SELECT/);
    }
  });
  it('acknowledges blocked signed OpenWA messages with no persistence or PII response', async () => {
    const query = vi.fn(); const connect = vi.fn();
    const target = createApp({ config: loadConfig({ ...base, LIVE_PILOT_WA_ALLOWLIST: '15550000001',
      OPENWA_WEBHOOK_SECRET: 'synthetic', OPENWA_SESSION_ID: 's' }),
      pool: { query, connect } as unknown as Pool, waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [],
    });
    const body = JSON.stringify({ event: 'message.received', sessionId: 's', data: {
      id: 'synthetic', type: 'text', body: 'private text', from: '15550000002@c.us',
    } });
    const response = await target.request('/webhooks/openwa', { method: 'POST', body, headers: {
      'x-openwa-signature': `sha256=${createHmac('sha256', 'synthetic').update(body).digest('hex')}`,
    } });
    expect(response.status).toBe(200); expect(await response.text()).toBe('');
    expect(query).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled();
  });
  it.each(['15550000002', '15550000001@lid', '15550000001@g.us', 'missing', 'corrupt'])('blocks queued address %s without identifier fallback', async (address) => {
    const fieldKey = Buffer.alloc(32);
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    query.mockResolvedValueOnce({ rows: [{ id: 'queued', contact_id: '15550000001', application_id: null,
      recipient_role: 'STUDENT', message_kind: 'REMINDER', expected_batch_generation: null,
      cipher_wa_address: address === 'missing' ? null : address === 'corrupt' ? '{}' : encryptField(address, fieldKey, 1),
      cipher_minimal_payload: 'must-not-decrypt', last_inbound_at: new Date(),
    }] });
    const send = vi.fn();
    expect((await dispatchOutbox({ query } as unknown as Pool, { send }, { fieldKey, approvedTemplates: [],
      serviceWindowHours: 24, now: new Date(), livePilotWaAllowlist: '15550000001' })).cancelled).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
  it.each(['STUDENT', 'ADMIN'])('cancels queued %s recipients outside the pilot including reminders', async (role) => {
    const fieldKey = Buffer.alloc(32);
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    query.mockResolvedValueOnce({ rows: [{ id: 'queued', contact_id: 'opaque-contact', application_id: null,
      recipient_role: role, message_kind: 'REMINDER', expected_batch_generation: null,
      cipher_wa_address: encryptField('15550000002', fieldKey, 1),
      cipher_minimal_payload: encryptField('synthetic', fieldKey, 1), last_inbound_at: new Date(),
    }] });
    const send = vi.fn().mockResolvedValue({ state: 'SENT', providerMessageId: 'synthetic' });
    const result = await dispatchOutbox({ query } as unknown as Pool, { send }, {
      fieldKey, approvedTemplates: ['REMINDER'], serviceWindowHours: 24, now: new Date(),
      livePilotWaAllowlist: '15550000001',
    });
    expect(send).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(1);
    expect(query.mock.calls[1]?.[0]).toContain("state='CANCELLED'");
  });
  it.each(['+15550000001', '15550000001@c.us', '15550000001@s.whatsapp.net'])('matches normalized individual address %s', (address) => {
    expect(pilotRecipientAllowed('15550000001', address)).toBe(true);
  });
  it.each(['15550000001@lid', '15550000001@g.us', '1555-0000001', '15550000002'])('denies ambiguous or other address %s', (address) => {
    expect(pilotRecipientAllowed('15550000001', address)).toBe(false);
  });
  it('keeps the empty setting unrestricted', () => {
    expect(pilotRecipientAllowed('', 'legacy-contact')).toBe(true);
  });
  it('canonicalizes explicitly configured digits and plus E164 numbers', () => {
    expect(loadConfig({ ...base, LIVE_PILOT_WA_ALLOWLIST: '+15550000001, 15550000002' }).LIVE_PILOT_WA_ALLOWLIST)
      .toBe('15550000001,15550000002');
  });
  it.each([' ', ',', '+012345678', '1555 0000001', '15550000001@c.us', '++15550000001', '15550000001,', '1234567890123456'])('fails closed for invalid config %j', (value) => {
    expect(() => loadConfig({ ...base, LIVE_PILOT_WA_ALLOWLIST: value })).toThrow();
  });
  it('rejects before any database interaction even for admin commands', async () => {
    const connect = vi.fn();
    const outcome = await handleInboundMessage({ connect } as unknown as Pool, {
      waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), tokenKey: Buffer.alloc(32),
      keyVersion: 1, now: '2026-01-01T00:00:00Z', adminAllowlist: ['15550000002'],
      livePilotWaAllowlist: '15550000001',
    }, { kind: 'message', messageId: 'synthetic', from: '15550000002', timestamp: '1', type: 'text', text: 'APPROVE synthetic token Own' });
    expect(outcome.accepted).toBe(false);
    expect(connect).not.toHaveBeenCalled();
  });
});
