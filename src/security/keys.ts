import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// Local development convenience only. Production must mount an approved secret.
export async function loadKeyFile(path: string, environment: string): Promise<Buffer> {
  try {
    const raw = await readFile(path);
    const text = raw.toString('utf8').trim();
    const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : raw;
    if (key.length !== 32) throw new Error('KEY_LENGTH_INVALID');
    return key;
  } catch {
    if (environment === 'production') throw new Error('KEY_UNAVAILABLE');
    const key = randomBytes(32);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, key.toString('hex'), { mode: 0o600 });
    return key;
  }
}
