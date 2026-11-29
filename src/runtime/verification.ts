import type { Pool } from 'pg';
import { DocumentAiRest } from '../adapters/document-ai-rest.js';
import { ShortLivedFileTokenProvider } from '../adapters/verification-token.js';
import type { RetryOptions } from '../adapters/http.js';
import type { FileScanner } from '../security/scanner.js';
import { FinancialGuard } from '../security/financial-guard.js';

export interface VerificationOcrConfig {
  readonly credential: { readonly kind: 'short-lived-file'; readonly path: string; readonly expiresAt: number };
  readonly pool: Pool;
  readonly runId: string;
  readonly quotes: unknown;
  readonly projectId: string;
  readonly location: string;
  readonly processorId: string;
  readonly processorVersion?: string;
  readonly scanner: FileScanner;
}

// Explicit isolated verification entrypoint, never selected by production startup.
// No Workspace/messaging adapters, refresh, hidden retry or automatic run provisioning.
export function buildVerificationOcr(config: VerificationOcrConfig, options: Pick<RetryOptions, 'fetchImpl'> = {}): DocumentAiRest {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(config.runId)) throw new Error('FINANCIAL_RUN_REQUIRED');
  if (config.credential.kind !== 'short-lived-file'
      || !/^[a-z][a-z0-9-]{4,62}$/.test(config.projectId)
      || !/^[a-z]+(?:-[a-z]+[0-9])?$/.test(config.location)
      || !/^[a-zA-Z0-9_-]+$/.test(config.processorId)
      || (config.processorVersion !== undefined && !/^[a-zA-Z0-9_-]+$/.test(config.processorVersion))) {
    throw new Error('INVALID_VERIFICATION_SCOPE');
  }
  return new DocumentAiRest({
    baseUrl: `https://${config.location}-documentai.googleapis.com`,
    projectId: config.projectId, location: config.location, processorId: config.processorId,
    ...(config.processorVersion !== undefined ? { processorVersion: config.processorVersion } : {}),
    tokens: new ShortLivedFileTokenProvider(config.credential.path, config.credential.expiresAt),
    financialGuard: new FinancialGuard(config.pool, config.quotes, 500, config.runId),
    preflightScanner: config.scanner, maxPages: 1, maxBytes: 1024 * 1024,
  }, { ...options, retries: 0 });
}
