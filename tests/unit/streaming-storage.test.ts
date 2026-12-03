import { describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';

describe('EncryptedFilesystemStorage.putStream', () => {
  it('encrypts and hashes streamed bytes and decrypts back identically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'po-stream-'));
    try {
      const storage = new EncryptedFilesystemStorage(dir);
      const key = randomBytes(32);
      const payload = Buffer.from('Hello PaperOffice streaming upload!');
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload.subarray(0, 10));
          controller.enqueue(payload.subarray(10));
          controller.close();
        },
      });
      const stored = await storage.putStream('drafts/app1/doc1/original.bin', stream, key, 1024);
      expect(stored.byteSize).toBe(payload.length);
      expect(stored.sha256).toHaveLength(64);
      const decrypted = await storage.read('drafts/app1/doc1/original.bin', key);
      expect(decrypted.equals(payload)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects oversize streams and cleans up .partial files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'po-stream-over-'));
    try {
      const storage = new EncryptedFilesystemStorage(dir);
      const key = randomBytes(32);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.alloc(600, 0x41));
          controller.close();
        },
      });
      await expect(storage.putStream('drafts/app1/doc2/original.bin', stream, key, 500)).rejects.toThrow('UPLOAD_OVERSIZE');
      const files = await readdir(join(dir, 'drafts/app1/doc2'));
      expect(files).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
