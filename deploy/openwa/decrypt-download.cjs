'use strict';
// Deployment-local, dependency-free replacement for the pinned CDN downloader.
const https = require('node:https');
const { performance } = require('node:perf_hooks');
const DECODED_LIMIT = 15 * 1024 * 1024;
const WIRE_LIMIT = DECODED_LIMIT + 26; // CBC padding (<=16) + MAC (10)
const SLOT = Symbol.for('paperoffice.openwa.decrypt.active.v1');
const fail = code => new Error(code);
exports.run = async (message, options, operation) => {
  const context = globalThis[Symbol.for('paperoffice.openwa.api.context.v1')]?.storage.getStore();
  if (context) options = { ...options,
    signal: options.signal ? AbortSignal.any([options.signal, context.signal]) : context.signal,
    deadlineMs: Math.min(options.deadlineMs ?? 10000, context.deadline - performance.now()) };
  if (globalThis[SLOT]) throw fail('MEDIA_BUSY'); // no queue of retained messages/buffers
  if (!Number.isSafeInteger(message.size) || message.size <= 0 || message.size > DECODED_LIMIT) throw fail('MEDIA_DECODED_LIMIT');
  if (options.signal?.aborted) throw fail('MEDIA_CANCELLED');
  const duration = options.deadlineMs ?? 10000;
  if (!Number.isFinite(duration) || duration <= 0 || duration > 10000) throw fail('MEDIA_DEADLINE');
  const deadline = performance.now() + duration;
  globalThis[SLOT] = true;
  try {
    const result = await operation({ ...options, deadline });
    if (options.signal?.aborted) throw fail('MEDIA_CANCELLED');
    if (performance.now() >= deadline) throw fail('MEDIA_DEADLINE');
    if (result.length > DECODED_LIMIT) throw fail('MEDIA_DECODED_LIMIT');
    return result;
  } finally { globalThis[SLOT] = false; }
};
exports.download = (input, { deadline, signal, useragent } = {}) => new Promise((resolve, reject) => {
  let url;
  try { url = new URL(input); } catch { reject(fail('MEDIA_URL')); return; }
  // Deliberately narrow: additional CDN hosts require reviewed evidence, never a wildcard.
  if (url.protocol !== 'https:' || url.hostname !== 'mmg.whatsapp.net' || url.port || url.username || url.password || url.hash) { reject(fail('MEDIA_URL')); return; }
  if (!Number.isFinite(deadline)) { reject(fail('MEDIA_DEADLINE')); return; }
  let req, response, timer, settled = false, chunks = [], bytes = 0;
  function finish(error, value) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    if (error) { chunks = []; response?.destroy(); req?.destroy(); reject(error); }
    else { chunks = []; resolve(value); }
  }
  const cancel = () => finish(fail('MEDIA_CANCELLED'));
  if (signal?.aborted) { cancel(); return; }
  signal?.addEventListener('abort', cancel, { once: true });
  timer = setTimeout(() => finish(fail('MEDIA_DEADLINE')), Math.max(1, deadline - performance.now()));
  try {
    req = https.request(url, { method: 'GET', agent: false, maxHeaderSize: 16384, headers: {
      'User-Agent': typeof useragent === 'string' ? useragent : 'WhatsApp/2.16.352',
      Origin: 'https://web.whatsapp.com/', Referer: 'https://web.whatsapp.com/',
      'Accept-Encoding': 'identity'
    } }, res => {
      response = res;
      if (res.statusCode >= 300 && res.statusCode < 400) { finish(fail('MEDIA_REDIRECT')); return; }
      if (res.statusCode !== 200) { finish(fail('MEDIA_STATUS')); return; }
      if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') { finish(fail('MEDIA_ENCODING')); return; }
      const length = res.headers['content-length'];
      if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > WIRE_LIMIT)) { finish(fail('MEDIA_LENGTH')); return; }
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > WIRE_LIMIT) { finish(fail('MEDIA_WIRE_LIMIT')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (performance.now() >= deadline) finish(fail('MEDIA_DEADLINE'));
        else if (!settled) finish(null, Buffer.concat(chunks, bytes));
      });
      res.on('error', () => finish(fail('MEDIA_TRANSPORT')));
      res.on('aborted', () => finish(fail('MEDIA_TRANSPORT')));
    });
    // Count raw HTTP octets after TLS as well as body bytes (chunk framing cannot
    // evade the budget). TLS record/kernel buffers remain bounded transport overhead.
    req.on('socket', socket => {
      let octets = 0;
      socket.on('data', chunk => {
        octets += chunk.length;
        if (octets > WIRE_LIMIT + 65536) finish(fail('MEDIA_WIRE_LIMIT'));
      });
    });
    req.on('error', () => finish(fail('MEDIA_TRANSPORT')));
    req.end();
  } catch { finish(fail('MEDIA_TRANSPORT')); }
});
