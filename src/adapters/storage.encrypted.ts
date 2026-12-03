import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { StoredObject, StagingStorage } from './storage.js';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const CHUNK_BYTES = 256 * 1024;

function safePath(root: string, key: string): string {
  if (key.length === 0 || key.includes('\0') || isAbsolute(key) || key.includes('\\') || key.split('/').includes('..')) {
    throw new Error('STAGING_KEY_INVALID');
  }
  const base = resolve(root);
  const target = resolve(base, key);
  if (target === base || !target.startsWith(base + sep)) throw new Error('STAGING_KEY_INVALID');
  return target;
}

function assertKey(keyBytes: Buffer): void {
  if (keyBytes.length !== 32) throw new Error('STAGING_KEY_LENGTH_INVALID');
}

export class EncryptedFilesystemStorage implements StagingStorage {
  constructor(private readonly root: string) {}

  async put(key: string, plaintext: Buffer, keyBytes: Buffer): Promise<StoredObject> {
    assertKey(keyBytes);
    const target = safePath(this.root, key);
    const partial = `${target}.partial`;
    await mkdir(resolve(target, '..'), { recursive: true, mode: 0o700 });

    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', keyBytes, nonce);
    const hash = createHash('sha256');

    const handle = await open(partial, 'w', 0o600);
    try {
      await handle.write(nonce);
      // Encrypt and hash in bounded chunks to avoid allocating a second full-file ciphertext Buffer.
      for (let offset = 0; offset < plaintext.length; offset += CHUNK_BYTES) {
        const slice = plaintext.subarray(offset, Math.min(offset + CHUNK_BYTES, plaintext.length));
        hash.update(slice);
        const encChunk = cipher.update(slice);
        if (encChunk.length > 0) await handle.write(encChunk);
      }
      const tail = cipher.final();
      if (tail.length > 0) await handle.write(tail);
      await handle.write(cipher.getAuthTag());
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(partial, target);
    return { byteSize: plaintext.length, sha256: hash.digest('hex') };
  }

  async putStream(
    key: string,
    stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
    keyBytes: Buffer,
    maxBytes: number,
  ): Promise<StoredObject> {
    assertKey(keyBytes);
    const target = safePath(this.root, key);
    const partial = `${target}.partial`;
    await mkdir(resolve(target, '..'), { recursive: true, mode: 0o700 });

    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', keyBytes, nonce);
    const hash = createHash('sha256');
    let byteSize = 0;

    const handle = await open(partial, 'w', 0o600);
    let closed = false;
    try {
      await handle.write(nonce);
      for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        if (chunk.length === 0) continue;
        byteSize += chunk.length;
        if (byteSize > maxBytes) {
          throw Object.assign(new Error('UPLOAD_OVERSIZE'), { code: 'UPLOAD_OVERSIZE' });
        }
        hash.update(chunk);
        const encChunk = cipher.update(chunk);
        if (encChunk.length > 0) await handle.write(encChunk);
      }
      const tail = cipher.final();
      if (tail.length > 0) await handle.write(tail);
      await handle.write(cipher.getAuthTag());
      await handle.sync();
      await handle.close();
      closed = true;
      await rename(partial, target);
      return { byteSize, sha256: hash.digest('hex') };
    } catch (error) {
      if (!closed) await handle.close().catch(() => {});
      await unlink(partial).catch(() => {});
      throw error;
    }
  }

  async read(key: string, keyBytes: Buffer): Promise<Buffer> {
    assertKey(keyBytes);
    const bytes = await readFile(safePath(this.root, key));
    if (bytes.length < NONCE_BYTES + TAG_BYTES) throw new Error('STAGING_OBJECT_CORRUPT');
    const nonce = bytes.subarray(0, NONCE_BYTES);
    const tag = bytes.subarray(bytes.length - TAG_BYTES);
    const body = bytes.subarray(NONCE_BYTES, bytes.length - TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', keyBytes, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  }

  async delete(key: string): Promise<void> {
    try { await unlink(safePath(this.root, key)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(safePath(this.root, key));
      return true;
    } catch {
      return false;
    }
  }

  async listWithAge(): Promise<readonly { readonly key: string; readonly modifiedAtMs: number }[]> {
    const base = resolve(this.root);
    const result: Array<{ key: string; modifiedAtMs: number }> = [];
    for (const key of await this.listKeys()) {
      try {
        const info = await stat(resolve(base, key));
        result.push({ key, modifiedAtMs: info.mtimeMs });
      } catch {
        result.push({ key, modifiedAtMs: Number.NEGATIVE_INFINITY });
      }
    }
    return result;
  }

  async listKeys(): Promise<string[]> {
    const base = resolve(this.root);
    const keys: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
      if (entries === null) return;
      for (const entry of entries) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) keys.push(relative(base, full).split(sep).join('/'));
      }
    };
    await walk(base);
    return keys.sort();
  }
}
