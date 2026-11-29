import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// The upstream plugin does NOT sign. Keep its shared-secret hop on loopback;
// PaperOffice receives an HMAC over the exact bytes (not a reserialized object).
export function createRelay({ pluginSecret, signingSecret, targetUrl }) {
  if (!pluginSecret || !signingSecret || pluginSecret === signingSecret) throw new Error('Distinct relay secrets required');
  const target = new URL(targetUrl);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('Invalid relay target');
  const expected = Buffer.from(pluginSecret);
  return http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/events') { res.writeHead(404); res.end(); return; }
    const supplied = Buffer.from(typeof req.headers['x-webhook-secret'] === 'string' ? req.headers['x-webhook-secret'] : '');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { res.writeHead(401); res.end(); return; }
    try {
      const chunks = []; let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 2 * 1024 * 1024) { res.writeHead(413); res.end(); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const signature = `sha256=${createHmac('sha256', signingSecret).update(body).digest('hex')}`;
      const response = await fetch(target, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', 'x-openwa-signature': signature }, body,
      });
      await response.body?.cancel();
      res.writeHead(response.ok ? 204 : 503); res.end();
    } catch { if (!res.headersSent) res.writeHead(503); res.end(); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createRelay({ pluginSecret: process.env.OPENWA_PLUGIN_SECRET, signingSecret: process.env.OPENWA_WEBHOOK_SECRET, targetUrl: process.env.OPENWA_RELAY_TARGET });
  server.listen(Number(process.env.OPENWA_RELAY_PORT ?? 8091), '127.0.0.1');
}
