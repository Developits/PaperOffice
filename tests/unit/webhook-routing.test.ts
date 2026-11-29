import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';

function app(env: NodeJS.ProcessEnv = {}) {
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
  return createApp({
    config: loadConfig({ DATABASE_URL: 'postgresql://synthetic/test', ...env }),
    pool: { query } as unknown as Pool,
    waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [],
  });
}

function metaBody(wabaId = '', phoneNumberId = ''): string {
  return JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: wabaId,
    changes: [{ field: 'messages', value: { metadata: { phone_number_id: phoneNumberId },
      statuses: [{ id: 'forged-status', recipient_id: 'synthetic', status: 'delivered', timestamp: '1700000000' }],
    } }],
  }] });
}

function postMeta(target: ReturnType<typeof app>, body: string, secret: string) {
  return target.request('/webhooks/whatsapp', { method: 'POST', body,
    headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` },
  });
}

describe('selected webhook routes', () => {
  it.each(['openwa', 'gupshup', 'meta'])('only registers GET and POST routes for %s', async (provider) => {
    const paths = { openwa: '/webhooks/openwa', gupshup: '/webhooks/gupshup', meta: '/webhooks/whatsapp' };
    const target = app({ WHATSAPP_PROVIDER: provider });
    for (const [name, path] of Object.entries(paths)) {
      for (const method of ['GET', 'POST']) {
        const response = await target.request(path, { method });
        if (name !== provider) expect(response.status).toBe(404);
        else expect(response.status).not.toBe(404);
      }
    }
  });

  it('accepts a selected Meta signature, identity and verification challenge', async () => {
    const target = app({ WHATSAPP_PROVIDER: 'meta', META_WABA_ID: 'waba-1', META_PHONE_NUMBER_ID: 'phone-1',
      META_APP_SECRET: 'synthetic-secret', META_VERIFY_TOKEN: 'synthetic-token' });
    const response = await target.request('/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=synthetic-token&hub.challenge=challenge');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('challenge');
    expect((await postMeta(target, metaBody('waba-1', 'phone-1'), 'synthetic-secret')).status).toBe(200);
    expect((await postMeta(target, metaBody('wrong-waba', 'phone-1'), 'synthetic-secret')).status).toBe(403);
    expect((await postMeta(target, metaBody('waba-1', 'wrong-phone'), 'synthetic-secret')).status).toBe(403);
    expect((await postMeta(target, metaBody('waba-1', 'phone-1'), 'wrong-secret')).status).toBe(403);
  });

  it('preserves selected OpenWA signed probes', async () => {
    const body = JSON.stringify({ event: 'test', sessionId: 'session-1', data: {} });
    const response = await app({ OPENWA_WEBHOOK_SECRET: 'synthetic-secret', OPENWA_SESSION_ID: 'session-1' })
      .request('/webhooks/openwa', { method: 'POST', body, headers: {
        'x-openwa-signature': `sha256=${createHmac('sha256', 'synthetic-secret').update(body).digest('hex')}`,
      } });
    expect(response.status).toBe(200);
  });

  it('preserves selected Gupshup authenticated probes', async () => {
    const target = app({ WHATSAPP_PROVIDER: 'gupshup', GUPSHUP_WEBHOOK_TOKEN: 'synthetic-token' });
    expect((await target.request('/webhooks/gupshup?token=synthetic-token')).status).toBe(200);
    expect((await target.request('/webhooks/gupshup', { method: 'POST', body: '{}',
      headers: { 'x-gupshup-webhook-token': 'synthetic-token' } })).status).toBe(200);
  });
  it.each(['META_WABA_ID', 'META_PHONE_NUMBER_ID', 'META_APP_SECRET', 'META_VERIFY_TOKEN'])('rejects unconfigured %s for the selected Meta provider', async (field) => {
    for (const invalid of ['', '   ', 'replace_me', ' replace_me ']) {
      const env = { WHATSAPP_PROVIDER: 'meta', META_WABA_ID: 'waba-1', META_PHONE_NUMBER_ID: 'phone-1',
        META_APP_SECRET: 'synthetic-secret', META_VERIFY_TOKEN: 'synthetic-token', [field]: invalid };
      const target = app(env);
      if (field === 'META_VERIFY_TOKEN') {
        const query = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': invalid, 'hub.challenge': 'challenge' });
        expect((await target.request(`/webhooks/whatsapp?${query}`)).status).toBe(403);
      } else {
        const body = metaBody(env.META_WABA_ID, env.META_PHONE_NUMBER_ID);
        expect((await postMeta(target, body, env.META_APP_SECRET)).status).toBe(403);
      }
    }
  });
  it('rejects the audit empty-key Meta forgery with default OpenWA configuration', async () => {
    expect((await postMeta(app(), metaBody(), '')).status).toBe(404);
  });
});
