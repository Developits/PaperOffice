import { createPool } from '../../src/repositories/db.js';
import { reserveStaging, finalizeStaging } from '../../src/repositories/staging-quota.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
const [root, key, mode] = process.argv.slice(2) as [string, string, string];
const pool = createPool(process.env['DATABASE_URL']!, 1);
try {
  const r = await reserveStaging(pool, root, { globalBytes: 100, globalFiles: 1, contactBytes: 100, contactFiles: 1, minFreeBytes: 0 }, { contactId: 'child-contact', bytes: 70, key });
  console.log(JSON.stringify(r));
  if (mode === 'crash') {
    await finalizeStaging(pool, r.id, async () => {
      await new EncryptedFilesystemStorage(root).put(key, Buffer.from('synthetic'), Buffer.alloc(32, 1));
      process.kill(process.pid, 'SIGKILL');
    });
  }
} catch (error) {
  if ((error as Error).message === 'STAGING_QUOTA') process.exitCode = 3;
  else throw error;
} finally { await pool.end(); }
