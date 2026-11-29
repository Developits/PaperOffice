import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { loadConfig } from '../../src/config.js';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
import { createDomainJobProcessor } from '../../src/jobs/processor.js';
import { handleDomainJob } from '../../src/jobs/dispatcher.js';
import { withTransaction } from '../../src/repositories/db.js';
import { enqueueJob } from '../../src/repositories/ledger.js';

let pool: Pool;
beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });

describe('live messaging-only ledger execution', () => {
  it('makes prequeued nonmessaging jobs DEAD, not successful/retryable, while dispatch remains available', async () => {
    const config = loadConfig({ DATABASE_URL: 'postgresql://synthetic',
      LIVE_MESSAGING_ONLY: 'true', PROVIDER_MODE: 'live', SCANNER_MODE: 'native',
      DIRECT_SENSITIVE_MEDIA_ENABLED: 'false', LIVE_PILOT_WA_ALLOWLIST: '+15555550123',
      OPENWA_API_KEY: 'synthetic', OPENWA_SESSION_ID: 'synthetic',
      GOOGLE_APPLICATION_CREDENTIALS_FILE: '/nonexistent/never-read-cloud.json',
      GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE: '/nonexistent/never-read-workspace.json',
    });
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_FORBIDDEN'));
    try {
      const providers = await buildRuntimeProviders(config);
      const processor = createDomainJobProcessor({ pool, providers, liveMessagingOnly: true,
        livePilotWaAllowlist: config.LIVE_PILOT_WA_ALLOWLIST, sensitiveMediaEnabled: false,
        storageKey: Buffer.alloc(32), fieldKey: Buffer.alloc(32), tokenKey: Buffer.alloc(32),
        tempStorageRoot: '/nonexistent/never-read-staging', maxFileBytes: 1024, maxPages: 1,
        diskHighWatermark: 80, tempRetentionDays: 7, batchQuietSeconds: 10, reviewDeferSeconds: 600,
        serviceWindowHours: 24, approvedTemplates: [], spreadsheetId: '', sheetTabId: '',
      });
      for (const kind of ['ingest', 'extract', 'sync', 'reconcile', 'dispatch'] as const) {
        await withTransaction(pool, (client) => enqueueJob(client, {
          id: `prequeued-${kind}`, idempotencyKey: `prequeued:${kind}`, kind,
        }));
        expect(await handleDomainJob(pool, { jobId: `prequeued-${kind}`, operation: kind }, processor))
          .toBe(kind === 'dispatch');
        const row = await pool.query<{ state: string; last_error_code: string | null }>(
          'SELECT state, last_error_code FROM jobs WHERE id=$1', [`prequeued-${kind}`]);
        expect(row.rows[0]).toMatchObject(kind === 'dispatch'
          ? { state: 'SUCCEEDED' }
          : { state: 'DEAD', last_error_code: 'LIVE_MESSAGING_ONLY_DISABLED' });
      }
      expect(network).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });
});
