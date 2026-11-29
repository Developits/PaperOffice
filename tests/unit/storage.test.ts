import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';

let root: string;
let storage: EncryptedFilesystemStorage;
const key = randomBytes(32);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'paperoffice-stage-'));
  storage = new EncryptedFilesystemStorage(root);
});

describe('encrypted staging storage', () => {
  it('round-trips bytes with a bounded hash and opaque key', async () => {
    const bytes = Buffer.from('synthetic passport fixture');
    const result = await storage.put('drafts/app/doc/1/original.pdf', bytes, key);
    expect(result.byteSize).toBe(bytes.length);
    expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(await storage.read('drafts/app/doc/1/original.pdf', key)).toEqual(bytes);
    expect(await storage.exists('drafts/app/doc/1/original.pdf')).toBe(true);
    expect(await storage.listKeys()).toEqual(['drafts/app/doc/1/original.pdf']);
  });

  it('never stores plaintext and uses private permissions', async () => {
    const bytes = Buffer.from('SECRET_SYNTHETIC_VALUE');
    await storage.put('drafts/a/b/1/original.png', bytes, key);
    const raw = await readFile(join(root, 'drafts/a/b/1/original.png'));
    expect(raw.toString()).not.toContain('SECRET_SYNTHETIC_VALUE');
    const fileStat = await stat(join(root, 'drafts/a/b/1/original.png'));
    expect(fileStat.mode & 0o777).toBe(0o600);
  });

  it('rejects traversal, absolute and ambiguous keys', async () => {
    await expect(storage.put('../escape', Buffer.from('x'), key)).rejects.toThrow('STAGING_KEY_INVALID');
    await expect(storage.put('/etc/passwd', Buffer.from('x'), key)).rejects.toThrow('STAGING_KEY_INVALID');
    await expect(storage.read('a/../../b', key)).rejects.toThrow('STAGING_KEY_INVALID');
  });

  it('fails closed on a tampered or wrong-key object', async () => {
    await storage.put('drafts/x/1/original.pdf', Buffer.from('payload'), key);
    await expect(storage.read('drafts/x/1/original.pdf', randomBytes(32))).rejects.toThrow();
    const target = join(root, 'drafts/x/1/original.pdf');
    const raw = await readFile(target);
    raw[raw.length - 1] = raw[raw.length - 1]! ^ 0xff;
    const { writeFile } = await import('node:fs/promises');
    await writeFile(target, raw);
    await expect(storage.read('drafts/x/1/original.pdf', key)).rejects.toThrow();
  });

  it('deletes an object cleanly', async () => {
    await storage.put('drafts/x/2/original.pdf', Buffer.from('p'), key);
    await storage.delete('drafts/x/2/original.pdf');
    await expect(storage.delete('drafts/x/2/original.pdf')).resolves.toBeUndefined();
    expect(await storage.exists('drafts/x/2/original.pdf')).toBe(false);
    expect(await storage.listKeys()).toEqual([]);
  });
});
