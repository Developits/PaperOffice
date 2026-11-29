// Synthetic loopback exercises the actual installed, optionally patched decrypt export.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const path = process.env.OPENWA_DECRYPT_ROOT || '/opt/openwa/node_modules/@open-wa/decrypt';
const load = createRequire(`${path}/package.json`);
const { decryptMedia } = load('./dist/index.cjs');
const key = Buffer.alloc(32, 7);
const expanded = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(32), 'WhatsApp Document Keys', 112));
function encrypted(plain) {
  const cipher = crypto.createCipheriv('aes-256-cbc', expanded.subarray(16, 48), expanded.subarray(0, 16));
  const bytes = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([bytes, crypto.createHmac('sha256', expanded.subarray(48, 80)).update(expanded.subarray(0, 16)).update(bytes).digest().subarray(0, 10)]);
}
const plain = Buffer.from('harmless synthetic document');
const body = encrypted(plain);
let mode = 'ok', requests = 0, closed = 0, boundaryBody;
const server = http.createServer((req, res) => {
  requests++;
  req.on('close', () => closed++);
  if (mode === 'redirect') { res.writeHead(302, { location: '/target' }); res.end(); }
  else if (mode === 'length') { res.writeHead(200, { 'content-length': 20000000 }); res.end(); }
  else if (mode === 'encoding') { res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(body); }
  else if (mode === 'overflow') { res.writeHead(200); const t = setInterval(() => res.write(Buffer.alloc(65536)), 1); res.on('close', () => clearInterval(t)); }
  else if (mode === 'stall') { res.writeHead(200); res.write('x'); }
  else if (mode === 'headers') { /* deliberately no headers */ }
  else if (mode === 'error') { res.writeHead(503); res.end(); }
  else if (mode === 'boundary') res.end(boundaryBody);
  else if (mode === 'tamper') { const corrupt = Buffer.from(body); corrupt[0] ^= 1; res.end(corrupt); }
  else if (mode === 'truncated') { res.writeHead(200, { 'content-length': body.length + 1 }); res.write(body); setTimeout(() => res.destroy(), 10); }
  else res.end(body);
});
function message(extra = {}) { return { clientUrl: 'https://mmg.whatsapp.net/file', mediaKey: key.toString('base64'), filehash: 'synthetic', type: 'document', mimetype: 'application/pdf', size: plain.length, ...extra }; }
test('actual decrypt rejects oversized upstream before unbounded buffering', async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  // Keep actual sockets/HTTP streaming, substitute only TLS transport/DNS for offline loopback.
  const original = https.request;
  https.request = (url, options, cb) => http.request(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, options, cb);
  // Unpatched upstream uses global fetch; route that to the same isolated fixture as well.
  const originalFetch = global.fetch;
  global.fetch = (url, options) => originalFetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}`, options);
  try {
    mode = 'length';
    await assert.rejects(decryptMedia(message()), /MEDIA_(WIRE_LIMIT|LENGTH)/);
    mode = 'ok';
    assert.deepEqual(await decryptMedia(message()), plain);
    for (const [fixture, error] of [['redirect', /MEDIA_REDIRECT/], ['encoding', /MEDIA_ENCODING/], ['overflow', /MEDIA_WIRE_LIMIT/], ['error', /MEDIA_STATUS/]]) {
      mode = fixture; const before = requests;
      await assert.rejects(decryptMedia(message()), error);
      assert.equal(requests - before, 1, 'no redirects or retry');
    }
    for (const fixture of ['stall', 'headers']) {
      mode = fixture; const beforeClosed = closed, start = Date.now();
      await assert.rejects(decryptMedia(message(), { deadlineMs: 60 }), /MEDIA_DEADLINE/);
      assert.ok(Date.now() - start < 1000);
      await new Promise(r => setTimeout(r, 30));
      assert.ok(closed > beforeClosed, 'deadline must close upstream socket');
    }
    mode = 'stall';
    const first = decryptMedia(message(), { deadlineMs: 120 });
    const firstRejected = assert.rejects(first, /MEDIA_DEADLINE/);
    const beforeBusy = requests;
    await assert.rejects(decryptMedia(message()), /MEDIA_BUSY/);
    const esm = await import(`${path}/dist/index.mjs`);
    await assert.rejects(esm.decryptMedia(message()), /MEDIA_BUSY/);
    await firstRejected;
    assert.equal(requests - beforeBusy, 1, 'busy calls allocate no request');
    mode = 'ok';
    assert.deepEqual(await esm.decryptMedia(message()), plain, 'slot released after timeout');
    for (const url of ['http://mmg.whatsapp.net/file', 'https://evil.invalid/file', 'https://user:pass@mmg.whatsapp.net/file', 'https://mmg.whatsapp.net:444/file']) {
      const before = requests;
      await assert.rejects(decryptMedia(message({ clientUrl: url })), /MEDIA_URL/);
      assert.equal(requests, before);
    }
    await assert.rejects(decryptMedia(message({ size: 15 * 1024 * 1024 + 1 })), /MEDIA_DECODED_LIMIT/);
    const abort = new AbortController(); mode = 'stall';
    const pending = decryptMedia(message(), { signal: abort.signal });
    setTimeout(() => abort.abort(), 30);
    await assert.rejects(pending, /MEDIA_CANCELLED/);
    mode = 'ok'; assert.deepEqual(await decryptMedia(message()), plain);
    // Real CBC/MAC verification remains upstream's implementation.
    mode = 'tamper'; await assert.rejects(decryptMedia(message()), /authentication failed/);
    mode = 'truncated'; await assert.rejects(decryptMedia(message()), /MEDIA_TRANSPORT/);
    mode = 'ok';
    const boundary = Buffer.alloc(15 * 1024 * 1024, 65);
    boundaryBody = encrypted(boundary); mode = 'boundary';
    assert.deepEqual(await decryptMedia(message({ size: boundary.length })), boundary);
    boundaryBody = null;
    console.log('PASS bounded CJS/ESM decrypt: 15MiB boundary, length/chunk overflow, encoding, redirect, no retry, header/body deadline + socket close, cancellation, shared busy gate/release, URL/decoded-size policy, MAC/truncation');
  } finally { https.request = original; global.fetch = originalFetch; server.closeAllConnections(); await new Promise(r => server.close(r)); }
});
