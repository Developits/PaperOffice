import { expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
it.each(['not-a-uuid', ' ', '00000000-0000-0000-0000-00000000000Z'])('rejects malformed authorization ID %s without normalizing it', id => {
  expect(() => loadConfig({ DATABASE_URL: 'postgresql://synthetic', PAID_RUN_AUTHORIZATION_ID: id })).toThrow();
});
it('denies full-live startup without a run authorization before reading Cloud credentials', async () => {
  const config = loadConfig({ DATABASE_URL: 'postgresql://synthetic', PROVIDER_MODE: 'live',
    DIRECT_SENSITIVE_MEDIA_ENABLED: 'false', GOOGLE_APPLICATION_CREDENTIALS_FILE: '/does-not-exist',
    OPENWA_API_KEY: 'synthetic', OPENWA_SESSION_ID: 'synthetic' });
  await expect(buildRuntimeProviders(config, undefined, Buffer.alloc(32))).rejects.toThrow('FINANCIAL_RUN_REQUIRED');
});
