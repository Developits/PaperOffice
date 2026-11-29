import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenWaWhatsappGateway } from '../../src/adapters/openwa-rest.js';
import { encodeOpenWaMediaId } from '../../src/conversation/openwa-webhook.js';
import { syntheticPdf } from '../../src/adapters/media.js';

interface Captured {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server;
let baseUrl = '';
const requests: Captured[] = [];
const pdf = syntheticPdf(1);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const captured: Captured = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      requests.push(captured);
      if (req.url === '/api/sessions/session-1/messages/send-text') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ messageId: 'openwa-msg-1', timestamp: 1_700_000_000 }));
        return;
      }
      if (req.url?.includes('/messages/') && req.url.endsWith('/media')) {
        res.writeHead(200, { 'content-type': 'application/pdf' });
        res.end(pdf);
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('SERVER_ADDRESS');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function gateway(): OpenWaWhatsappGateway {
  return new OpenWaWhatsappGateway({
    baseUrl,
    apiKey: 'test-api-key',
    sessionId: 'session-1',
    protocol: 'session-api',
    timeoutMs: 5_000,
  }, { retries: 0 });
}

describe('OpenWA REST adapter', () => {
  it('sends text to a normalized @c.us chat with the API key header', async () => {
    requests.length = 0;
    const result = await gateway().send({
      recipientRole: 'STUDENT',
      contactId: 'contact-uuid',
      toWaAddress: '+880 1700-001111',
      kind: 'STATUS',
      text: 'hello',
    });
    expect(result).toEqual({ providerMessageId: 'openwa-msg-1', state: 'SENT' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers['x-api-key']).toBe('test-api-key');
    expect(JSON.parse(requests[0]!.body)).toEqual({
      chatId: '8801700001111@c.us', text: 'hello',
    });
  });

  it('passes a privacy id through and renders buttons as a text list', async () => {
    requests.length = 0;
    await gateway().send({
      recipientRole: 'STUDENT',
      contactId: 'contact-uuid',
      toWaAddress: '123456789@lid',
      kind: 'STATUS',
      text: 'Choose',
      buttons: [{ id: 'CONFIRM', title: 'Confirm' }, { id: 'EDIT', title: 'Edit' }],
    });
    expect(JSON.parse(requests[0]!.body)).toEqual({
      chatId: '123456789@lid',
      text: 'Choose\n\n1. Confirm\n2. Edit',
    });
  });

  it('resolves and downloads media only from this session media route', async () => {
    requests.length = 0;
    const adapter = gateway();
    const mediaId = encodeOpenWaMediaId('8801700001111@c.us', 'msg-1');
    const resolution = await adapter.resolve(mediaId);
    expect(resolution.url).toContain('/api/sessions/session-1/messages/');
    expect(resolution.url).toContain('/msg-1/media');

    const asset = await adapter.download(resolution);
    expect(asset.bytes.equals(pdf)).toBe(true);
    expect(asset.mimeType).toBe('application/pdf');
    expect(requests[0]?.headers['x-api-key']).toBe('test-api-key');
  });

  it('rejects malformed media ids and foreign media URLs', async () => {
    const adapter = gateway();
    await expect(adapter.resolve('https://example.com/media')).rejects.toThrow(
      'OPENWA_MEDIA_ID_INVALID',
    );
    await expect(adapter.download({
      url: 'https://attacker.example/api/sessions/session-1/messages/x/y/media',
      bearerToken: 'test-api-key',
    })).rejects.toThrow('MEDIA_URL_NOT_ALLOWED');
    await expect(adapter.download({
      url: `${baseUrl}/api/sessions/other/messages/x/y/media`,
      bearerToken: 'test-api-key',
    })).rejects.toThrow('MEDIA_URL_NOT_ALLOWED');
  });
});
