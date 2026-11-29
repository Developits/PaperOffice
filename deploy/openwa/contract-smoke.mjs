// Run inside the built image with --network none. No WhatsApp browser/session.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { createApiMiddleware, ApiServer } from '@open-wa/api';
import { ConfigSchema } from '@open-wa/config';
import plugin from '@open-wa/integration-webhook';
import { createRelay } from './relay.mjs';
import configInput from './wa.config.mjs';

const config = ConfigSchema.parse(configInput);
let args;
const client = { sendText: async (...values) => { args = values; return 'true_12345678900@c.us_TEST'; } };
const api = createApiMiddleware(client, { config, basePath: '/api' });
const response = await api.request('/messages/sendText', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey }, body: JSON.stringify({ to: '12345678900@c.us', content: 'test-only' }) });
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { success: true, data: 'true_12345678900@c.us_TEST' });
assert.deepEqual(args.slice(0, 2), ['12345678900@c.us', 'test-only']);
const server = new ApiServer({ config }); server.setQR('synthetic-qr-not-linkable');
assert.deepEqual(await (await server.getApp().request('/qr')).json(), { qr: 'synthetic-qr-not-linkable', note: 'Scan this QR code in WhatsApp' });
let received;
const target = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  assert.equal(req.headers['x-openwa-signature'], `sha256=${createHmac('sha256', 'test-signing').update(body).digest('hex')}`);
  received = JSON.parse(body); res.writeHead(204); res.end();
});
await new Promise(r => target.listen(0, '127.0.0.1', r));
const relay = createRelay({ pluginSecret: 'test-plugin', signingSecret: 'test-signing', targetUrl: `http://127.0.0.1:${target.address().port}/webhooks/openwa` });
await new Promise(r => relay.listen(0, '127.0.0.1', r));
const logger = { info() {}, debug() {}, warn() {}, error() {} };
const hooks = await plugin({ config: plugin.configSchema.parse({ url: `http://127.0.0.1:${relay.address().port}/events`, headers: { 'X-Webhook-Secret': 'test-plugin' }, events: ['message.received'] }), logger, sessionId: 'pilot' });
try {
  const message = { id: 'false_12345678900@c.us_TEST', from: '12345678900@c.us', type: 'chat', body: 'test-only' };
  await hooks.event({ event: 'message.received', payload: { message } });
  assert.equal(received.event, 'message.received');
  assert.equal(received.sessionId, 'pilot');
  assert.equal(typeof received.timestamp, 'number');
  assert.deepEqual(received.payload, { message });
  console.log('PASS: installed OpenWA 5.14.1 API sendText, config schema, /qr and real webhook plugin -> HMAC relay (synthetic client/events, network none)');
} finally {
  await hooks.dispose();
  await Promise.all([new Promise(r => relay.close(r)), new Promise(r => target.close(r))]);
}
