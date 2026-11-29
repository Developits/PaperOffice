import { describe, expect, it } from 'vitest';
import { MetaWhatsappGateway } from '../../src/adapters/whatsapp-rest.js';
import { GupshupWhatsappGateway } from '../../src/adapters/gupshup-rest.js';
import { OpenWaWhatsappGateway } from '../../src/adapters/openwa-rest.js';
import { requestBytesWithMeta } from '../../src/adapters/http.js';

describe('bounded binary downloads', () => {
  it('does not restart timed-out downloads', async () => {
    let calls = 0;
    await expect(requestBytesWithMeta({ url: 'https://media.test/file', method: 'GET' }, { baseDelayMs: 0, fetchImpl: (async () => { calls++; throw new DOMException('timeout', 'TimeoutError'); }) as typeof fetch })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(calls).toBe(1);
  });
  it.each(['http://media.test/file', 'https://user:pass@media.test/file', 'https://other.test/file'])('blocks unsafe authenticated redirect %s', async (location) => {
    let calls = 0;
    const options = { retries: 0, allowedRedirectHosts: ['media.test', 'other.test'], fetchImpl: (async () => { calls++; return calls === 1 ? new Response(null, { status: 302, headers: { location } }) : new Response('x'); }) as typeof fetch };
    await expect(requestBytesWithMeta({ url: 'https://media.test/file', method: 'GET', headers: { authorization: 'Bearer synthetic' } }, options)).rejects.toThrow();
    expect(calls).toBe(1);
  });
  it.each(['meta', 'gupshup', 'openwa'])('enforces caller ceiling in %s binary adapter', async (name) => {
    const options = { retries: 0, fetchImpl: (async () => new Response(new Uint8Array(9), { headers: { 'content-length': '9' } })) as typeof fetch };
    const gateway = name === 'meta' ? new MetaWhatsappGateway({ baseUrl: 'https://media.test', graphVersion: 'v21.0', phoneNumberId: 'fixture', accessToken: 'synthetic', allowedDownloadHosts: ['media.test'] }, options)
      : name === 'gupshup' ? new GupshupWhatsappGateway({ baseUrl: 'https://media.test', apiKey: 'synthetic', appName: 'fixture', sourceNumber: 'fixture', allowedMediaHosts: ['media.test'] }, options)
      : new OpenWaWhatsappGateway({ baseUrl: 'https://media.test', apiKey: 'synthetic', sessionId: 'fixture', protocol: 'session-api' }, options);
    const download = gateway.download.bind(gateway) as (resolution: { url: string; bearerToken: string }, limits: { maxBytes: number }) => Promise<unknown>;
    await expect(download({ url: 'https://media.test/api/sessions/fixture/messages/chat/id/media', bearerToken: 'synthetic' }, { maxBytes: 8 })).rejects.toThrow('MEDIA_DOWNLOAD_OVERSIZE');
  });
  it.each([undefined, '1'])('stops a missing/lying length stream at the ceiling (%s)', async (length) => {
    let reads = 0; let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull(c) { reads++; c.enqueue(new Uint8Array(5)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const options = { retries: 0, maxBytes: 8, fetchImpl: (async () => new Response(body, { headers: length ? { 'content-length': length } : {} })) as typeof fetch };
    await expect(requestBytesWithMeta({ url: 'https://media.test/file', method: 'GET' }, options)).rejects.toThrow('MEDIA_DOWNLOAD_OVERSIZE');
    expect(reads).toBe(2); expect(cancelled).toBe(true);
  });
  it('bounds a stalled body and aborts its request', async () => {
    let cancelled = false; let signal: AbortSignal | null | undefined;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const options = { retries: 0, maxBytes: 8, fetchImpl: (async (_url, init) => { signal = init?.signal; return new Response(body); }) as typeof fetch };
    await expect(requestBytesWithMeta({ url: 'https://media.test/file', method: 'GET', timeoutMs: 20 }, options)).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(signal?.aborted).toBe(true); expect(cancelled).toBe(true);
  }, 1000);
  it('accepts exact boundary chunks', async () => {
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); c.close(); } });
    const result = await requestBytesWithMeta({ url: 'https://media.test/file', method: 'GET' }, { retries: 0, maxBytes: 3, fetchImpl: (async () => new Response(body)) as typeof fetch });
    expect(result.bytes).toEqual(Buffer.from([1, 2, 3]));
  });
  it('rejects advertised oversize without reading and cancels body', async () => {
    let reads = 0; let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull(c) { reads++; c.enqueue(new Uint8Array(9)); c.close(); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const options = { retries: 0, maxBytes: 8, fetchImpl: (async () => new Response(body, { headers: { 'content-length': '9' } })) as typeof fetch };
    await expect(requestBytesWithMeta({ url: 'https://media.test/file', method: 'GET' }, options)).rejects.toThrow('MEDIA_DOWNLOAD_OVERSIZE');
    expect(reads).toBe(0); expect(cancelled).toBe(true);
  });
});
