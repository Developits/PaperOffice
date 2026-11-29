import { randomUUID } from 'node:crypto';
import { lstat, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { StagingStorage } from '../adapters/storage.js';
import { withTransaction } from './db.js';

export interface StagingQuotaLimits {
  globalBytes: number; globalFiles: number; contactBytes: number; contactFiles: number; minFreeBytes: number;
}
export const defaultStagingQuotas: StagingQuotaLimits = {
  globalBytes: 10 * 1024 ** 3, globalFiles: 10000, contactBytes: 128 * 1024 ** 2, contactFiles: 32, minFreeBytes: 64 * 1024 ** 2,
};
// One lock order for admission, finalize and reclamation across all workers.
const lock = async (c: PoolClient): Promise<void> => { await c.query('SELECT pg_advisory_xact_lock(73412052)'); };
async function inventory(root: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0; let files = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const path = join(dir, name); const info = await lstat(path);
      if (info.isSymbolicLink()) throw new Error('STAGING_UNSAFE_ENTRY');
      if (info.isDirectory()) await walk(path);
      else if (info.isFile()) { bytes += info.size; files++; }
      else throw new Error('STAGING_UNSAFE_ENTRY');
    }
  };
  await walk(root); return { bytes, files };
}
export async function reserveStaging(pool: Pool, root: string, limits: StagingQuotaLimits,
  input: { contactId: string; bytes: number; key: string }): Promise<{ id: string; key: string }> {
  if (!Number.isSafeInteger(input.bytes) || input.bytes < 1) throw new Error('STAGING_QUOTA');
  return withTransaction(pool, async c => {
    await lock(c);
    const physical = await inventory(root);
    const disk = await statfs(root, { bigint: true });
    const usage = await c.query<{ bytes: string; files: string; contact_bytes: string; contact_files: string; pending: string; pending_files: string }>(
      `SELECT COALESCE(sum(reserved_bytes),0)::text AS bytes, count(*)::text AS files,
       COALESCE(sum(reserved_bytes) FILTER (WHERE contact_id=$1),0)::text AS contact_bytes,
       count(*) FILTER (WHERE contact_id=$1)::text AS contact_files,
       COALESCE(sum(reserved_bytes) FILTER (WHERE state='PENDING'),0)::text AS pending,
       count(*) FILTER (WHERE state='PENDING')::text AS pending_files FROM staging_reservations`, [input.contactId]);
    const u = usage.rows[0]!;
    // Physical inventory includes legacy/orphan/partial ciphertext. Pending charges
    // add to it; max also preserves conservative charges after unlink-before-commit.
    if (Math.max(physical.bytes + Number(u.pending), Number(u.bytes)) + input.bytes > limits.globalBytes
      || Math.max(physical.files + Number(u.pending_files), Number(u.files)) + 1 > limits.globalFiles
      || Number(u.contact_bytes) + input.bytes > limits.contactBytes || Number(u.contact_files) + 1 > limits.contactFiles) throw new Error('STAGING_QUOTA');
    if (Number(u.pending_files) >= 2) throw new Error('STAGING_BUSY');
    if (disk.bavail * disk.bsize < BigInt(limits.minFreeBytes) + BigInt(input.bytes) + BigInt(u.pending)) throw new Error('STAGING_DISK_RESERVE');
    const id = randomUUID();
    await c.query(`INSERT INTO staging_reservations(id,staging_key,contact_id,reserved_bytes,state,expires_at)
      VALUES ($1,$2,$3,$4,'PENDING',now()+interval '5 minutes')`, [id, input.key, input.contactId, input.bytes]);
    return { id, key: input.key };
  });
}
export async function releaseStaging(pool: Pool, id: string): Promise<void> {
  await withTransaction(pool, async c => { await lock(c); await c.query("DELETE FROM staging_reservations WHERE id=$1 AND state='PENDING'", [id]); });
}
export async function finalizeStaging<T>(pool: Pool, id: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
  return withTransaction(pool, async c => {
    await lock(c);
    const r = await c.query("SELECT id FROM staging_reservations WHERE id=$1 AND state='PENDING' AND expires_at>now() FOR UPDATE", [id]);
    if (r.rowCount !== 1) throw new Error('STAGING_RESERVATION_EXPIRED');
    const result = await work(c);
    await c.query("UPDATE staging_reservations SET state='STORED' WHERE id=$1", [id]);
    return result;
  });
}
export async function reconcileStaging(pool: Pool, storage: StagingStorage): Promise<void> {
  await withTransaction(pool, async c => {
    await lock(c);
    const rows = await c.query<{ id: string; staging_key: string; state: string }>(
      `SELECT r.id,r.staging_key,r.state FROM staging_reservations r WHERE
       (r.state='STORED' OR r.expires_at<=now()) AND NOT EXISTS
       (SELECT 1 FROM document_parts p WHERE p.staging_key=r.staging_key)
       AND NOT EXISTS (SELECT 1 FROM extractions e WHERE e.ocr_staging_key=r.staging_key OR e.result_staging_key=r.staging_key)
       ORDER BY r.id LIMIT 100 FOR UPDATE`);
    for (const r of rows.rows) {
      for (const key of [r.staging_key, `${r.staging_key}.partial`]) {
        try { await storage.delete(key); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      }
      await c.query('DELETE FROM staging_reservations WHERE id=$1', [r.id]);
    }
  });
}
