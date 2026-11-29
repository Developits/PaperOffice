import { expect, it } from 'vitest';
import { FinancialGuard } from '../../src/security/financial-guard.js';
import { acceptancePlan, ACCEPTANCE_VERTEX_SCOPE } from '../../src/runtime/connected-acceptance.js';
const quote = () => ({ scope: ACCEPTANCE_VERTEX_SCOPE, currency: 'EUR', upperBoundCents: 27, evidence: 'Official EUR catalog and full documented pinned model context', validUntil: '2099-01-01T00:00:00Z', maxRequestBytes: 65536, maxPages: 1, maxInputTokens: 1048576, maxOutputTokens: 4096, inputTokenBound: 'GEMINI_3_1_FLASH_LITE_FULL_CONTEXT', utf8BytesBoundInputTokens: false, includesAllBillableUsage: true });
it('admits full-context pinned-model pricing without claiming bytes are tokens', () => {
  const guard = new FinancialGuard({} as never, [quote()]);
  expect(guard.quote(ACCEPTANCE_VERTEX_SCOPE, { requestBytes: 65536, pages: 1, outputTokens: 4096 }).maxInputTokens).toBe(1048576);
  expect(() => guard.quote(ACCEPTANCE_VERTEX_SCOPE, { requestBytes: 65537, pages: 1, outputTokens: 4096 })).toThrow('FINANCIAL_TRUSTED_QUOTE_REQUIRED');
});
it('rejects undersized context, wrong model/location and unsupported byte attestation', () => {
  for (const invalid of [{ ...quote(), maxInputTokens: 65536 }, { ...quote(), scope: ACCEPTANCE_VERTEX_SCOPE.replace('/eu/', '/global/') }, { ...quote(), scope: ACCEPTANCE_VERTEX_SCOPE.replace('3.1', '2.5') }, { ...quote(), inputTokenBound: undefined }]) {
    expect(() => new FinancialGuard({} as never, [invalid])).toThrow();
  }
});
it('advertises full context separately from serialized bytes in the no-network plan', () => {
  expect(acceptancePlan().vertexBounds).toMatchObject({ maxRequestBytes: 65536, maxInputTokens: 1048576, maxOutputTokens: 4096 });
});
