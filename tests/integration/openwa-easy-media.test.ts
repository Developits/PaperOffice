import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { OpenWaDeveloperMediaProvider } from '../../src/adapters/openwa-developer-media.js';
import { encodeOpenWaMediaId, normalizeOpenWaWebhook } from '../../src/conversation/openwa-webhook.js';

const chatId = '12345678900@c.us';
const messageId = `false_${chatId}_ABC123`;
const message = {
  id: messageId, from: chatId, chatId, fromMe: false, isGroupMsg: false, type: 'document',
  body: '', content: '', t: 1, timestamp: 1, to: '99999999999@c.us', self: 'in', ack: 1,
  sender: { id: chatId }, chat: { id: chatId, isGroup: false, contact: { id: chatId } },
  isMedia: true, isNotification: false, isQuotedMsgAvailable: false, mimetype: 'application/pdf',
};

describe('developer-only Easy API media boundary', () => {
  it('uses bounded real loopback HTTP for valid bytes, overflow, wrong identity, redirect and timeout', async () => {
    let mode = 'valid';
    let decrypts = 0;
    const server = createServer((req, res) => {
      expect(req.headers['x-api-key']).toBe('synthetic');
      if (mode === 'redirect') { res.writeHead(302, { location: 'http://127.0.0.1:1/leak' }).end(); return; }
      if (mode === 'timeout') { res.writeHead(200, { 'content-type': 'application/json' }); res.flushHeaders(); return; }
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET') {
        res.end(JSON.stringify({ success: true, data: mode === 'wrong' ? { ...message, from: '99999999999@c.us' } : message }));
      } else {
        decrypts++;
        const data = mode === 'overflow' ? Buffer.alloc(65).toString('base64') : 'JVBERi0xLjcK';
        res.end(JSON.stringify({ success: true, data: `data:application/pdf;base64,${data}` }));
      }
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const provider = new OpenWaDeveloperMediaProvider({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'synthetic', sessionId: 'pilot', allowedChatIds: [chatId], timeoutMs: 150 }, { retries: 3 });
    try {
      const resolution = await provider.resolve(encodeOpenWaMediaId(chatId, messageId));
      expect((await provider.download(resolution, { maxBytes: 64 })).bytes.toString()).toBe('%PDF-1.7\n');
      mode = 'overflow'; await expect(provider.download(resolution, { maxBytes: 64 })).rejects.toThrow('MEDIA_DOWNLOAD_OVERSIZE');
      const before = decrypts;
      mode = 'wrong'; await expect(provider.download(resolution, { maxBytes: 64 })).rejects.toThrow('OPENWA_MEDIA_MESSAGE_MISMATCH');
      expect(decrypts).toBe(before);
      mode = 'redirect'; await expect(provider.download(resolution, { maxBytes: 64 })).rejects.toThrow('PROVIDER_UNAVAILABLE');
      mode = 'timeout'; await expect(provider.download(resolution, { maxBytes: 64 })).rejects.toThrow('MEDIA_DOWNLOAD_TIMEOUT');
      expect(decrypts).toBe(before);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });

  it('refuses nonlocal gateways, empty developer allowlists and foreign or forged resolutions', async () => {
    const config = { baseUrl: 'http://127.0.0.1:8080', apiKey: 'synthetic', sessionId: 'pilot', allowedChatIds: [chatId] };
    expect(() => new OpenWaDeveloperMediaProvider({ ...config, baseUrl: 'https://example.org' })).toThrow('OPENWA_DEVELOPER_MEDIA_CONFIGURATION');
    expect(() => new OpenWaDeveloperMediaProvider({ ...config, allowedChatIds: [] })).toThrow('OPENWA_DEVELOPER_MEDIA_CONFIGURATION');
    const provider = new OpenWaDeveloperMediaProvider(config);
    await expect(provider.resolve(encodeOpenWaMediaId('99999999999@c.us', messageId))).rejects.toThrow('OPENWA_MEDIA_ID_INVALID');
    const resolution = await provider.resolve(encodeOpenWaMediaId(chatId, messageId));
    await expect(provider.download({ ...resolution, url: 'http://127.0.0.1:8080/api/messages/sendText' })).rejects.toThrow('MEDIA_URL_NOT_ALLOWED');
  });
  it('admits native v5 attachment metadata without the invented nested media block', () => {
    const result = normalizeOpenWaWebhook({ sessionId: 'pilot', event: 'message.received', payload: { message: {
      ...message, media: undefined, isMedia: true, mimetype: 'application/pdf', filename: 'passport.pdf', caption: 'passport', body: 'not-a-caption',
    } } }, { sessionId: 'pilot', strictPhoneIdentity: true });
    expect(result.events[0]).toMatchObject({ type: 'document', mediaId: encodeOpenWaMediaId(chatId, messageId), mimeType: 'application/pdf', filename: 'passport.pdf', caption: 'passport' });
  });

  it('looks up the exact authenticated message then downloads the documented decryptMedia data URL', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const provider = new OpenWaDeveloperMediaProvider({ baseUrl: 'http://127.0.0.1:8080', apiKey: 'synthetic', sessionId: 'pilot', allowedChatIds: [chatId] }, {
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), ...(init ? { init } : {}) });
        return Response.json({ success: true, data: calls.length === 1 ? message : 'data:application/pdf;base64,JVBERi0xLjcK' });
      }) as typeof fetch,
    });
    const result = await provider.download(await provider.resolve(encodeOpenWaMediaId(chatId, messageId)), { maxBytes: 64 });
    expect(result.bytes.toString()).toBe('%PDF-1.7\n');
    expect(result.mimeType).toBe('application/pdf');
    expect(calls[0]?.url).toBe(`http://127.0.0.1:8080/api/messages/get?messageId=${encodeURIComponent(messageId)}`);
    expect(calls[1]?.url).toBe('http://127.0.0.1:8080/api/media/decrypt');
    expect(JSON.parse(calls[1]!.init!.body as string)).toEqual({ message });
    expect(calls.every((call) => call.init?.redirect === 'error')).toBe(true);
  });
});
