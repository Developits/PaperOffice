// Synthetic transport only. These tests do not authenticate to Google.
import { expect, it } from 'vitest';
import { DocumentAiRest } from '../../src/adapters/document-ai-rest.js';
import { VertexAiRest } from '../../src/adapters/vertex-ai-rest.js';
import { StaticTokenProvider } from '../../src/adapters/google-auth.js';
it('denies both paid adapters without a durable guard before token or transport access', async () => {
  let calls = 0;
  const tokens = { getToken: async () => { calls++; return 'synthetic'; } };
  const fetchImpl: typeof fetch = async () => { calls++; return new Response('{}'); };
  const ocr = new DocumentAiRest({ baseUrl: 'https://synthetic.invalid', projectId: 'p', location: 'eu', processorId: 'ocr', tokens }, { fetchImpl, retries: 0 });
  const ai = new VertexAiRest({ baseUrl: 'https://synthetic.invalid', projectId: 'p', location: 'eu', modelId: 'synthetic', tokens: new StaticTokenProvider('synthetic') }, { fetchImpl, retries: 0 });
  await expect(ocr.process(Buffer.from('synthetic'), 'application/pdf')).rejects.toThrow('FINANCIAL_GUARD_REQUIRED');
  await expect(ai.extract({ fullText: '', pages: [], location: 'eu', schemaVersion: 'synthetic', processorVersion: 'synthetic' }, 'PASSPORT')).rejects.toThrow('FINANCIAL_GUARD_REQUIRED');
  expect(calls).toBe(0);
});
