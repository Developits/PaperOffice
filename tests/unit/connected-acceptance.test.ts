import { it, expect } from 'vitest';
import { acceptancePlan, acceptancePdf } from '../../src/runtime/connected-acceptance.js';
import { VertexAiRest, vertexEndpoint } from '../../src/adapters/vertex-ai-rest.js';

it('uses the documented EU multi-region hostname rather than inventing eu-aiplatform', () => {
  expect(vertexEndpoint('eu')).toBe('https://aiplatform.eu.rep.googleapis.com');
  expect(vertexEndpoint('europe-west4')).toBe('https://europe-west4-aiplatform.googleapis.com');
  expect(() => vertexEndpoint('eu/attacker')).toThrow('VERTEX_LOCATION_INVALID');
});

it('preflights two bounded genuine documents without auth, DB, network or invented prices', () => {
  const plan = acceptancePlan();
  expect(plan.ocrPages).toBe(2);
  expect(plan.vertexCalls).toBe(2);
  expect(plan.model).toBe('gemini-3.1-flash-lite');
  expect(plan.location).toBe('eu');
  expect(plan.pricing).toBe('PENDING_OPERATOR_REVIEWED_EUR_QUOTES');
  expect(plan.requests[0]?.body).toContain(acceptancePdf('PASSPORT').toString('base64'));
  expect(plan.requests[1]?.body).toContain('thinkingLevel');
  expect(plan.requests[1]?.body).not.toContain('thinkingBudget');
});

it('genuine Vertex request uses minimal thinking and fails closed on a partial finish', async () => {
  const ai = new VertexAiRest({ baseUrl: 'https://synthetic.invalid', projectId: 'synthetic', location: 'eu', modelId: 'gemini-3.1-flash-lite', maxOutputTokens: 4096, tokens: { getToken: async () => 'synthetic' }, financialGuard: { quote: () => ({ maxInputTokens: 100000 }), authorize: async () => {}, freeze: async () => {} } as never }, { retries: 0, fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{}' }] } }] })) });
  await expect(ai.extract({ fullText: 'SYNTHETIC', pages: [], location: 'europe-west2', schemaVersion: 'test', processorVersion: 'test' }, 'PASSPORT')).rejects.toThrow('VERTEX_INCOMPLETE_RESPONSE');
});
