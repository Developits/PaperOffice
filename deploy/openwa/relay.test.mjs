import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { createRelay } from './relay.mjs';

test('private relay authenticates plugin, signs unchanged raw body, propagates failure for durable retry', async () => {
  let captured;
  const target = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    captured = { body: Buffer.concat(chunks), signature: req.headers['x-openwa-signature'] };
    res.writeHead(503); res.end();
  });
  await new Promise(r => target.listen(0, '127.0.0.1', r));
  const relay = createRelay({ pluginSecret: 'plugin-secret', signingSecret: 'signing-secret', targetUrl: `http://127.0.0.1:${target.address().port}/webhooks/openwa` });
  await new Promise(r => relay.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${relay.address().port}/events`;
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
    assert.equal(captured, undefined);
    const body = '{ "event": "message.received", "payload": {} }';
    assert.equal((await fetch(url, { method: 'POST', headers: { 'x-webhook-secret': 'plugin-secret' }, body })).status, 503);
    assert.equal(captured.body.toString(), body);
    assert.equal(captured.signature, `sha256=${createHmac('sha256', 'signing-secret').update(body).digest('hex')}`);
  } finally {
    await Promise.all([new Promise(r => relay.close(r)), new Promise(r => target.close(r))]);
  }
});
