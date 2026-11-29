import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { loadConfig } from '../../src/config.js';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
import { OpenWaDeveloperMediaProvider } from '../../src/adapters/openwa-developer-media.js';
import { createDomainJobProcessor, type ProcessorDeps } from '../../src/jobs/processor.js';

const env = {
  DATABASE_URL: 'postgresql://synthetic', PROVIDER_MODE: 'live', WHATSAPP_PROVIDER: 'openwa',
  OPENWA_MEDIA_MODE: 'developer-staging', OPENWA_BASE_URL: 'http://127.0.0.1:18991',
  OPENWA_API_KEY: 'synthetic', OPENWA_SESSION_ID: 'synthetic',
  OPENWA_WEBHOOK_SECRET: 'synthetic-hook', LIVE_PILOT_WA_ALLOWLIST: '12345678900',
  SCANNER_MODE: 'native', SCANNER_SOCKET_PATH: '/run/isolated/validator.sock',
  DIRECT_SENSITIVE_MEDIA_ENABLED: 'true', LIVE_MESSAGING_ONLY: 'false',
};

describe('ordinary developer-only media runtime', () => {
  it('defaults disabled', () => {
    expect(loadConfig({ DATABASE_URL: env.DATABASE_URL }).OPENWA_MEDIA_MODE).toBe('disabled');
  });
  it.each([
    { PROVIDER_MODE: 'mock' }, { WHATSAPP_PROVIDER: 'meta' },
    { LIVE_MESSAGING_ONLY: 'true', DIRECT_SENSITIVE_MEDIA_ENABLED: 'false' },
    { DIRECT_SENSITIVE_MEDIA_ENABLED: 'false' }, { LIVE_PILOT_WA_ALLOWLIST: '' },
    { SCANNER_MODE: 'mock' }, { SCANNER_SOCKET_PATH: '' },
    { OPENWA_BASE_URL: 'http://example.test' }, { OPENWA_BASE_URL: 'http://127.0.0.1/api' },
    { OPENWA_BASE_URL: 'http://user:pass@127.0.0.1' },
    { OPENWA_API_KEY: '' }, { OPENWA_SESSION_ID: '' }, { OPENWA_WEBHOOK_SECRET: '' },
    { LIVE_PILOT_WA_ALLOWLIST: '123' },
  ])('rejects unsafe developer selection before construction %j', (override) => {
    expect(() => loadConfig({ ...env, ...override })).toThrow('OPENWA_DEVELOPER_STAGING_REQUIRES');
  });
  it.each(['extract', 'sync', 'reconcile', 'unknown'])('denies recovered %s before DB or provider access', async (kind) => {
    const query = vi.fn(() => { throw new Error('DB_FORBIDDEN'); });
    const deps = { developerMediaOnly: true, pool: { query } as unknown as Pool } as unknown as ProcessorDeps;
    await expect(createDomainJobProcessor(deps)({ id: 'recovered', applicationId: 'app', documentId: 'doc', kind }))
      .rejects.toMatchObject({ code: 'OPENWA_DEVELOPER_STAGING_ONLY', retryable: false });
    expect(query).not.toHaveBeenCalled();
  });
  it('selects the developer adapter without constructing paid or permanent providers', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    try {
      const providers = await buildRuntimeProviders(loadConfig(env));
      expect(providers.media).toBeInstanceOf(OpenWaDeveloperMediaProvider);
      await expect(providers.media.resolve('invalid')).rejects.toThrow('OPENWA_MEDIA_ID_INVALID');
      await expect(providers.drive.generateId()).rejects.toMatchObject({ retryable: false });
      await expect(providers.sheets.readRow(1)).rejects.toMatchObject({ retryable: false });
      await expect(providers.ocr.process(Buffer.alloc(0), 'application/pdf')).rejects.toMatchObject({ retryable: false });
      await expect(providers.ai.extract({ schemaVersion: '', processorVersion: '', location: '', pages: [], fullText: '' }, 'PASSPORT')).rejects.toMatchObject({ retryable: false });
      expect(network).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });
});
