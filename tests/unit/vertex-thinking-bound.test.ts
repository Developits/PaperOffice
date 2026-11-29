import { it, expect } from 'vitest';
import { VertexAiRest } from '../../src/adapters/vertex-ai-rest.js';
it('counts billed thinking tokens against the quoted generation bound', async () => {
  let frozen = false;
  const ai = new VertexAiRest({ baseUrl: 'https://synthetic.invalid', projectId: 'synthetic', location: 'eu', modelId: 'gemini-3.1-flash-lite', maxOutputTokens: 4096, tokens: { getToken: async () => 'synthetic' }, financialGuard: { quote: () => ({ maxInputTokens: 65536 }), authorize: async () => {}, freeze: async () => { frozen = true; } } as never }, { retries: 0, fetchImpl: async () => new Response(JSON.stringify({ candidates: [], usageMetadata: { candidatesTokenCount: 4000, thoughtsTokenCount: 100 } })) });
  await expect(ai.extract({ schemaVersion: 'test', processorVersion: 'test', location: 'eu', fullText: 'SYNTHETIC', pages: [] }, 'PASSPORT')).rejects.toThrow('FINANCIAL_PROVIDER_BOUND_EXCEEDED');
  expect(frozen).toBe(true);
});
