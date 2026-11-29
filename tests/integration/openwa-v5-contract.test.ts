import { describe, expect, it } from 'vitest';
import { OpenWaWhatsappGateway } from '../../src/adapters/openwa-rest.js';
import { normalizeOpenWaWebhook } from '../../src/conversation/openwa-webhook.js';

describe('OpenWA 5.14.1 Easy API contract', () => {
  it('posts sendText named arguments and maps success data to a provider id', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    const adapter = new OpenWaWhatsappGateway({ baseUrl: 'http://localhost:8080', apiKey: 'test', sessionId: 'pilot' }, {
      fetchImpl: (async (url, init) => {
        requests.push({ url: String(url), ...(init ? { init } : {}) });
        return Response.json({ success: true, data: 'true_12345678900@c.us_ABC123' });
      }) as typeof fetch,
    });
    expect(await adapter.send({ contactId: 'opaque', toWaAddress: '+12345678900', recipientRole: 'STUDENT', kind: 'STATUS', text: 'hello' })).toEqual({ state: 'SENT', providerMessageId: 'true_12345678900@c.us_ABC123' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('http://localhost:8080/api/messages/sendText');
    expect(JSON.parse(requests[0]!.init!.body as string)).toEqual({ to: '12345678900@c.us', content: 'hello' });
  });

  it('does not retry uncertain transport errors or server failures', async () => {
    for (const failure of ['network', 'server', 'bad-json'] as const) {
      let calls = 0;
      const adapter = new OpenWaWhatsappGateway({ baseUrl: 'http://localhost:8080', apiKey: 'test', sessionId: 'pilot' }, {
        retries: 3, baseDelayMs: 0,
        fetchImpl: (async () => {
          calls += 1;
          if (failure === 'network') throw new Error('lost response');
          return failure === 'server' ? Response.json({ error: 'uncertain' }, { status: 500 }) : new Response('invalid-json');
        }) as typeof fetch,
      });
      expect((await adapter.send({ contactId: 'opaque', toWaAddress: '12345678900', recipientRole: 'STUDENT', kind: 'STATUS', text: 'hello' })).state).toBe('UNKNOWN');
      expect(calls).toBe(1);
    }
  });

  it('quarantines malformed success payloads without throwing into retry', async () => {
    for (const body of [null, false, { success: true, data: false }, { success: true, data: 'not-a-message-id' }]) {
      const adapter = new OpenWaWhatsappGateway({ baseUrl: 'http://localhost:8080', apiKey: 'test', sessionId: 'pilot' }, { fetchImpl: (async () => Response.json(body)) as typeof fetch });
      expect((await adapter.send({ contactId: 'opaque', toWaAddress: '12345678900', recipientRole: 'STUDENT', kind: 'STATUS', text: 'hello' })).state).toBe('UNKNOWN');
    }
  });

  it('does not expose the invented session media API in Easy API mode', async () => {
    const adapter = new OpenWaWhatsappGateway({ baseUrl: 'http://localhost:8080', apiKey: 'test', sessionId: 'pilot' });
    await expect(adapter.resolve('openwa|v1|Y2hhdA|bXNn')).rejects.toThrow('OPENWA_EASY_API_MEDIA_DISABLED');
  });

  it('normalizes the plugin payload.message envelope and chat type with numeric timestamp', () => {
    const result = normalizeOpenWaWebhook({ webhookId: 'not-an-event-id', sessionId: 'pilot', event: 'message.received', timestamp: 1763560000123, payload: { message: { id: 'false_12345678900@c.us_ABC', from: '12345678900@c.us', type: 'chat', body: 'hello', fromMe: false, isGroupMsg: false, timestamp: 1763560000 } } }, { sessionId: 'pilot', strictPhoneIdentity: true });
    expect(result.accepted).toBe(true);
    expect(result.events).toEqual([{ kind: 'message', messageId: 'false_12345678900@c.us_ABC', from: '12345678900', type: 'text', text: 'hello', timestamp: '1763560000' }]);
  });
});
