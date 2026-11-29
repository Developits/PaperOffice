import { spawn } from 'node:child_process';
import { finalizeStaging } from '../../src/repositories/staging-quota.js';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool } from './helpers.js';
import { reserveStaging, reconcileStaging, releaseStaging } from '../../src/repositories/staging-quota.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
let pool: Pool;
let root: string;
const limits = { globalBytes: 100, globalFiles: 1, contactBytes: 100, contactFiles: 1, minFreeBytes: 0 };
beforeAll(async () => { pool = await migratedPool(); root = await mkdtemp(join(tmpdir(), 'quota-')); });
afterAll(async () => { await pool.end(); await rm(root, { recursive: true, force: true }); });
it('atomically admits only one concurrent reservation and keeps it across new clients', async () => {
  const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => reserveStaging(pool, root, limits, { contactId: 'quota-contact', bytes: 70, key: `quota/${i}` })));
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  await expect(reserveStaging(pool, root, limits, { contactId: 'other', bytes: 1, key: 'quota/restart' })).rejects.toThrow('STAGING_QUOTA');
  const winner = results.find(r => r.status === 'fulfilled');
  if (winner?.status !== 'fulfilled') throw new Error('missing winner');
  await releaseStaging(pool, winner.value.id);
  await releaseStaging(pool, winner.value.id);
});
it('retains crashed reservations until orphan bytes and partials are removed idempotently', async () => {
  const r = await reserveStaging(pool, root, limits, { contactId: 'quota-contact', bytes: 70, key: 'quota/crash' });
  const storage = new EncryptedFilesystemStorage(root);
  await storage.put(r.key, Buffer.from('orphan'), Buffer.alloc(32, 1));
  await writeFile(join(root, `${r.key}.partial`), 'partial-ciphertext');
  await pool.query("UPDATE staging_reservations SET expires_at=now()-interval '1 second' WHERE id=$1", [r.id]);
  await reconcileStaging(pool, storage);
  await reconcileStaging(pool, storage);
  expect(await storage.exists(r.key)).toBe(false);
  expect(await storage.exists(`${r.key}.partial`)).toBe(false);
  const next = await reserveStaging(pool, root, limits, { contactId: 'quota-contact', bytes: 70, key: 'quota/recovered' });
  await releaseStaging(pool, next.id);
});
it('counts every pending file in addition to preexisting physical objects', async () => {
  const legacy = join(root, 'legacy'); await mkdir(legacy);
  await writeFile(join(legacy, 'one'), 'x'); await writeFile(join(legacy, 'two'), 'x');
  const l = { ...limits, globalBytes: 1000, globalFiles: 4, contactFiles: 10, contactBytes: 1000 };
  const a = await reserveStaging(pool, root, l, { contactId: 'a', bytes: 10, key: 'a' });
  const b = await reserveStaging(pool, root, l, { contactId: 'b', bytes: 10, key: 'b' });
  try { await expect(reserveStaging(pool, root, l, { contactId: 'c', bytes: 10, key: 'c' })).rejects.toThrow('STAGING_QUOTA'); }
  finally { await pool.query("DELETE FROM staging_reservations WHERE staging_key IN ('a','b','c')"); await releaseStaging(pool, a.id); await releaseStaging(pool, b.id); await rm(legacy, { recursive: true }); }
});
it('caps aggregate pending downloads across independent contacts', async () => {
  const l = { ...limits, globalBytes: 1000, globalFiles: 10, contactFiles: 10, contactBytes: 1000 };
  const a = await reserveStaging(pool, root, l, { contactId: 'busy-a', bytes: 10, key: 'busy/a' });
  const b = await reserveStaging(pool, root, l, { contactId: 'busy-b', bytes: 10, key: 'busy/b' });
  try { await expect(reserveStaging(pool, root, l, { contactId: 'busy-c', bytes: 10, key: 'busy/c' })).rejects.toThrow('STAGING_BUSY'); }
  finally { await pool.query("DELETE FROM staging_reservations WHERE staging_key LIKE 'busy/%'"); await releaseStaging(pool, a.id); await releaseStaging(pool, b.id); }
});
function child(key: string, mode = 'reserve'): Promise<{ code: number | null; signal: string | null; output: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--v8-pool-size=1', '--import', 'tsx', 'tests/helpers/quota-child.ts', root, key, mode], {
      env: { UV_THREADPOOL_SIZE: '1', GOMAXPROCS: '1', PATH: '/usr/local/bin:/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir(), DATABASE_URL: process.env['DATABASE_URL']! },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = ''; let error = '';
    p.stdout.on('data', b => { output += String(b); }); p.stderr.on('data', b => { error += String(b); });
    p.once('error', reject); p.once('close', (code, signal) => { if (code !== 0 && code !== 3 && signal !== 'SIGKILL') reject(new Error(error)); else resolve({ code, signal, output }); });
  });
}
it('serializes independent processes and persists admission after every process exits', async () => {
  const results = await Promise.all(Array.from({ length: 4 }, (_, i) => child(`process/${i}`)));
  expect(results.filter(r => r.code === 0)).toHaveLength(1);
  expect(results.filter(r => r.code === 3)).toHaveLength(3);
  expect((await child('process/restart')).code).toBe(3);
  const winner = results.find(r => r.code === 0)!;
  await releaseStaging(pool, (JSON.parse(winner.output) as { id: string }).id);
});
it('reclaims real SIGKILL during encrypted finalization without trusting elapsed job leases', async () => {
  const result = await child('process/crash', 'crash');
  const r = JSON.parse(result.output) as { id: string; key: string };
  expect(result.code).not.toBe(0);
  expect((await pool.query('SELECT state FROM staging_reservations WHERE id=$1', [r.id])).rows[0]?.state).toBe('PENDING');
  const storage = new EncryptedFilesystemStorage(root);
  expect(await storage.exists(r.key)).toBe(true);
  await expect(reserveStaging(pool, root, limits, { contactId: 'other', bytes: 70, key: 'blocked' })).rejects.toThrow('STAGING_QUOTA');
  await pool.query("UPDATE staging_reservations SET expires_at=now()-interval '1 second' WHERE id=$1", [r.id]);
  await reconcileStaging(pool, storage); await reconcileStaging(pool, storage);
  expect(await storage.exists(r.key)).toBe(false);
  let wrote = false;
  await expect(finalizeStaging(pool, r.id, async () => { wrote = true; })).rejects.toThrow('STAGING_RESERVATION_EXPIRED');
  expect(wrote).toBe(false);
});
it('fails closed on disk reserve before admission', async () => {
  await expect(reserveStaging(pool, root, { ...limits, minFreeBytes: Number.MAX_SAFE_INTEGER }, { contactId: 'quota-contact', bytes: 1, key: 'quota/disk' })).rejects.toThrow('STAGING_DISK_RESERVE');
});
