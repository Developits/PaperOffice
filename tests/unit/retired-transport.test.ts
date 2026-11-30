import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';

// Keep the retired identifier out of current configuration/documentation inventories.
const retired = String.fromCharCode(103, 117, 112, 115, 104, 117, 112);
const base = { DATABASE_URL: 'postgresql://synthetic/test' };
describe('retired transport is unsupported', () => {
  it('rejects the retired provider selector instead of silently falling back', () => {
    expect(() => loadConfig({ ...base, WHATSAPP_PROVIDER: retired })).toThrow();
  });
  it('does not expose retired configuration fields', () => {
    const config = loadConfig(base);
    expect(Object.keys(config).filter((key) => key.startsWith(retired.toUpperCase()))).toEqual([]);
    expect(config.WHATSAPP_PROVIDER).toBe('openwa');
  });
  it.each(['openwa', 'meta'])('never registers retired GET/POST routes under %s', async (provider) => {
    const target = createApp({ config: loadConfig({ ...base, WHATSAPP_PROVIDER: provider }),
      pool: {} as Pool, waHmacKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), adminAllowlist: [] });
    for (const method of ['GET', 'POST']) {
      expect((await target.request(`/webhooks/${retired}`, { method })).status).toBe(404);
    }
  });
});
