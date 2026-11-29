import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { loadConfig } from '../../src/config.js';
import { buildRuntimeProviders } from '../../src/runtime/providers.js';
import { startValidator } from '../../src/security/validator-service.js';
import { IsolatedScanner } from '../../src/security/isolated-scanner.js';

describe('isolated scanner transport', () => {
  it('runs a private service that denies native tool outage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'validator-'));
    const socket = join(dir, 'validate.sock');
    const server = await startValidator({ socketPath: socket, scratchRoot: dir, clamBinary: '/missing/clamdscan', minFreeBytes: 0 });
    try {
      await expect(new IsolatedScanner({ socketPath: socket, maxBytes: 100, maxPages: 2 }).scan(Buffer.from('%PDF-fixture'), 'application/pdf')).rejects.toThrow('SCANNER_UNAVAILABLE');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('wires the worker runtime to the isolated transport', async () => {
    const runtime = await buildRuntimeProviders(loadConfig({ DATABASE_URL: 'postgresql://synthetic', SCANNER_MODE: 'native', SCANNER_SOCKET_PATH: '/run/scanner/validate.sock' }));
    expect(runtime.scanner).toBeInstanceOf(IsolatedScanner);
  });
  it('forbids live attachment mode without the isolated transport', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgresql://synthetic', PROVIDER_MODE: 'live' })).toThrow('LIVE_INTAKE_REQUIRES_ISOLATED_NATIVE_SCANNER');
  });
  it('sends bytes only over the private socket and accepts a bounded verdict', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scan-socket-'));
    const socket = join(dir, 'scanner.sock');
    const server = createServer((req, res) => {
      expect(req.url).toBe('/scan');
      expect(req.headers['x-max-pages']).toBe('2');
      let body = '';
      req.on('data', (chunk) => { body += String(chunk); });
      req.on('end', () => {
        expect(body).toBe('%PDF-fixture');
        res.end(JSON.stringify({ status: 'PASSED' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      await expect(new IsolatedScanner({ socketPath: socket, maxBytes: 100, maxPages: 2 }).scan(Buffer.from('%PDF-fixture'), 'application/pdf')).resolves.toEqual({ status: 'PASSED' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
