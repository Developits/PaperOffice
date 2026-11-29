import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as auth from '../../src/adapters/google-auth.js';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
import { OpenWaWhatsappGateway } from '../../src/adapters/openwa-rest.js';
import { NativeScanner } from '../../src/security/scanner.js';
import type { Pool } from 'pg';
import { createDomainJobProcessor, type ProcessorDeps } from '../../src/jobs/processor.js';
import { loadConfig } from '../../src/config.js';

vi.mock('node:fs/promises', { spy: true });

const env = {
  DATABASE_URL: 'postgresql://synthetic', LIVE_MESSAGING_ONLY: 'true',
  PROVIDER_MODE: 'live', DIRECT_SENSITIVE_MEDIA_ENABLED: 'false',
  LIVE_PILOT_WA_ALLOWLIST: '+15555550123', SCANNER_MODE: 'native',
};

describe('messaging-only providers', () => {
  it('retains ordinary full-live credential requirements', async () => {
    await expect(buildRuntimeProviders(loadConfig({ ...env, LIVE_MESSAGING_ONLY: 'false',
      OPENWA_API_KEY: 'synthetic', OPENWA_SESSION_ID: 'synthetic',
    }))).rejects.toThrow('GOOGLE_APPLICATION_CREDENTIALS_FILE_REQUIRED_FOR_LIVE_MODE');
  });
  it('refuses missing real transport credentials rather than using a mock fallback', async () => {
    await expect(buildRuntimeProviders(loadConfig(env)))
      .rejects.toThrow('OPENWA_API_KEY_AND_SESSION_ID_REQUIRED_FOR_LIVE_MODE');
  });
  it('constructs real transport without loading credentials and denies every disabled operation without network', async () => {
    const credentials = vi.spyOn(auth, 'loadServiceAccountProvider');
    const reads = vi.spyOn(fs, 'readFile');
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    try {
      const providers = await buildRuntimeProviders(loadConfig({ ...env,
        OPENWA_API_KEY: 'synthetic', OPENWA_SESSION_ID: 'synthetic',
      }));
      expect(providers.whatsapp).toBeInstanceOf(OpenWaWhatsappGateway);
      expect(providers.scanner).toBeInstanceOf(NativeScanner);
      const operations = [
        () => providers.media.resolve('synthetic'),
        () => providers.media.download({ url: 'https://invalid.test', bearerToken: '' }),
        () => providers.ocr.process(Buffer.alloc(0), 'application/pdf'),
        () => providers.ai.extract({ schemaVersion: '', processorVersion: '', location: '', pages: [], fullText: '' }, 'PASSPORT'),
        () => providers.drive.generateId(), () => providers.drive.resolveFolder('key', 'parent'),
        () => providers.drive.upload('id', 'name', 'parent', 0),
        () => providers.drive.get('id'), () => providers.drive.archive('id', 'key'),
        () => providers.sheets.readRow(1), () => providers.sheets.updateCells(1, {}),
        () => providers.sheets.readBack(1, 'key'), () => providers.sheets.findRowByUuid!('uuid'),
      ];
      for (const operation of operations) {
        await expect(operation()).rejects.toMatchObject({ code: 'LIVE_MESSAGING_ONLY_DISABLED', retryable: false });
      }
      expect(credentials).not.toHaveBeenCalled();
      expect(reads).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });
});

describe('messaging-only queued jobs', () => {
  it.each(['ingest', 'extract', 'sync', 'reconcile', 'unknown'])('fails closed before any DB, byte or provider access: %s', async (kind) => {
    const query = vi.fn(() => { throw new Error('DB_MUST_NOT_BE_READ'); });
    const access = vi.fn(() => { throw new Error('PROVIDERS_MUST_NOT_BE_READ'); });
    const deps = { liveMessagingOnly: true, pool: { query } as unknown as Pool,
      get providers() { access(); throw new Error('PROVIDERS_MUST_NOT_BE_READ'); },
    } as unknown as ProcessorDeps;
    await expect(createDomainJobProcessor(deps)({ id: 'prequeued', applicationId: 'app', documentId: 'doc', kind }))
      .rejects.toMatchObject({ code: 'LIVE_MESSAGING_ONLY_DISABLED', retryable: false });
    expect(query).not.toHaveBeenCalled();
    expect(access).not.toHaveBeenCalled();
  });
});

describe('messaging-only startup', () => {
  it('defaults off and preserves ordinary configuration', () => {
    expect(loadConfig({ DATABASE_URL: env.DATABASE_URL }).LIVE_MESSAGING_ONLY).toBe(false);
  });
  it.each([
    { PROVIDER_MODE: 'mock' }, { DIRECT_SENSITIVE_MEDIA_ENABLED: 'true' },
    { LIVE_PILOT_WA_ALLOWLIST: '' }, { SCANNER_MODE: 'mock' },
  ])('refuses unsafe combination %j', (override) => {
    expect(() => loadConfig({ ...env, ...override })).toThrow('LIVE_MESSAGING_ONLY');
  });
  it('accepts explicit live messaging configuration', () => {
    expect(loadConfig(env).LIVE_MESSAGING_ONLY).toBe(true);
  });
});
