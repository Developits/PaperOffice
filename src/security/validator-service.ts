import { createServer, type Server } from 'node:http';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { NativeScanner, type NativeScannerConfig } from './scanner.js';

export interface ValidatorConfig extends NativeScannerConfig { readonly socketPath: string }

// Run ONLY in the no-network, no-secret native tool container. No config/env-file
// loader, database connection, app storage mount or public listener belongs here.
export async function startValidator(config: ValidatorConfig): Promise<Server> {
  const maxBytes = config.maxBytes ?? 15 * 1024 * 1024;
  const maxPages = config.maxPages ?? 15;
  let busy = false;
  const server = createServer({ maxHeaderSize: 4096 }, (req, res) => {
    const deny = (code: number): void => { res.writeHead(code, { Connection: 'close' }); res.end(); };
    if (req.method !== 'POST' || req.url !== '/scan') { deny(404); return; }
    const length = Number(req.headers['content-length']);
    const requestedPages = Number(req.headers['x-max-pages']);
    const requestedBytes = Number(req.headers['x-max-bytes']);
    const mime = req.headers['content-type'];
    if (!Number.isSafeInteger(length) || length < 1 || length > maxBytes
      || !Number.isSafeInteger(requestedPages) || requestedPages < 1
      || !Number.isSafeInteger(requestedBytes) || requestedBytes < length
      || !['application/pdf', 'image/png', 'image/jpeg'].includes(String(mime))) { deny(413); return; }
    if (busy) { deny(503); return; }
    busy = true;
    let started = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => req.destroy(), 30_000);
    req.on('close', () => { clearTimeout(timer); if (!started) busy = false; });
    req.on('error', () => { /* no body/path/provider error logging */ });
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > length || size > maxBytes) req.destroy();
      else chunks.push(chunk);
    });
    req.on('end', () => {
      started = true;
      void (async () => {
        try {
          if (size !== length) { deny(400); return; }
          const scanner = new NativeScanner({ ...config, timeoutMs: 5000,
            maxPages: Math.min(maxPages, requestedPages), maxBytes: Math.min(maxBytes, requestedBytes) });
          const verdict = await scanner.scan(Buffer.concat(chunks, size), String(mime));
          res.writeHead(200, { 'content-type': 'application/json', Connection: 'close' });
          res.end(JSON.stringify(verdict));
        } catch { deny(503); }
        finally { busy = false; clearTimeout(timer); }
      })();
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5000;
  server.maxConnections = 8;
  // Socket volume is dedicated to this service, not a general host directory.
  try {
    const old = await lstat(config.socketPath);
    if (!old.isSocket()) throw new Error('VALIDATOR_SOCKET_NOT_SOCKET');
    await unlink(config.socketPath);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.socketPath, resolve);
  });
  await chmod(config.socketPath, 0o660);
  return server;
}
