import { it, expect } from 'vitest';
import { requestJson } from '../../src/adapters/http.js';

it('captures the full provider body before parsing, including rejected partial results', async () => {
  const captured: unknown[] = [];
  const body = '{"document":{"text":"SYNTHETIC private text","pages":[{}]},"extra":{"layout":true}}';
  await requestJson({ url: 'https://synthetic.invalid', method: 'POST' }, {
    retries: 0, fetchImpl: async () => new Response(body),
    captureResponse: async response => { captured.push(response); },
  });
  expect(captured).toEqual([{ status: 200, body, requestId: null }]);
});

it('fails closed on evidence persistence failure without retrying or returning a result', async () => {
  let calls = 0;
  await expect(requestJson({ url: 'https://synthetic.invalid', method: 'POST' }, {
    retries: 3, fetchImpl: async () => { calls++; return new Response('{}'); },
    captureResponse: async () => { throw new Error('private filesystem path'); },
  })).rejects.toThrow('PROVIDER_EVIDENCE_FAILED');
  expect(calls).toBe(1);
});

it('captures malformed and HTTP error bodies before rejecting without exposing them', async () => {
  for (const status of [200, 503]) {
    const captured: unknown[] = [];
    await expect(requestJson({ url: 'https://synthetic.invalid', method: 'POST' }, {
      retries: 0, fetchImpl: async () => new Response('PRIVATE invalid json', { status }),
      captureResponse: async response => { captured.push(response); },
    })).rejects.toThrow(status === 200 ? 'INVALID_JSON_RESPONSE' : 'PROVIDER_ERROR');
    expect(captured).toEqual([{ status, body: 'PRIVATE invalid json', requestId: null }]);
  }
});
