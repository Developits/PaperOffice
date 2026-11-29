// Deliberately fabricated fixture quote, ONLY for synthetic transport tests.
// Never use as a Google price or live authorization configuration.
import type { Pool } from 'pg';
import { FinancialGuard, type PaidQuote } from '../../src/security/financial-guard.js';
export function syntheticQuote(scope: string, cents = 1): PaidQuote {
  return { scope, currency: 'EUR', upperBoundCents: cents, evidence: 'SYNTHETIC_NOT_A_GOOGLE_PRICE',
    validUntil: '2099-01-01T00:00:00Z', maxRequestBytes: 100000, maxPages: 15,
    maxInputTokens: 100000, maxOutputTokens: 1024, utf8BytesBoundInputTokens: true, includesAllBillableUsage: true };
}
export function syntheticGuard(pool: Pool, scopes: string[], cents = 1): FinancialGuard {
  return new FinancialGuard(pool, scopes.map(s => syntheticQuote(s, cents)));
}
export const syntheticPreflight = { scan: async () => ({ status: 'PASSED' as const }) };
