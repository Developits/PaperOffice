import { afterEach, expect, it } from 'vitest';
import { mkdtemp, writeFile, chmod, rm, symlink, link, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ShortLivedFileTokenProvider } from '../../src/adapters/verification-token.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'token-test-'));
  roots.push(root);
  await chmod(root, 0o700);
  const path = join(root, 'access-token.txt');
  await writeFile(path, 'synthetic-token\n', { mode: 0o600 });
  return path;
}
it('reads a private bounded synthetic token without OAuth refresh', async () => {
  const provider = new ShortLivedFileTokenProvider(await fixture(), Date.now() + 600_000);
  expect(await provider.getToken()).toBe('synthetic-token');
});

it.each(['public', 'parent', 'symlink', 'ancestor', 'hardlink', 'empty', 'large', 'newline', 'stale', 'missing', 'directory'])('denies unsafe %s files without disclosing contents', async kind => {
  let path = await fixture();
  if (kind === 'public') await chmod(path, 0o644);
  if (kind === 'parent') await chmod(roots.at(-1)!, 0o755);
  if (kind === 'symlink') { await symlink(path, path + '.link'); path += '.link'; }
  if (kind === 'ancestor') { await symlink(roots.at(-1)!, roots.at(-1)! + '/alias'); path = roots.at(-1)! + '/alias/access-token.txt'; }
  if (kind === 'hardlink') await link(path, path + '.link');
  if (kind === 'empty') await writeFile(path, '');
  if (kind === 'large') await writeFile(path, 'x'.repeat(8193));
  if (kind === 'newline') await writeFile(path, 'synthetic\nsecret');
  if (kind === 'stale') await utimes(path, new Date(0), new Date(0));
  if (kind === 'missing') path += '.missing';
  if (kind === 'directory') path = roots.at(-1)!;
  await expect(new ShortLivedFileTokenProvider(path, Date.now() + 600_000).getToken()).rejects.toThrow(/^VERIFICATION_TOKEN_UNAVAILABLE$/);
});
it.each([0, NaN, Infinity, -1, 7_200_000])('rejects expired or unbounded lifetime %s', async offset => {
  await expect(new ShortLivedFileTokenProvider(await fixture(), Date.now() + offset).getToken()).rejects.toThrow('VERIFICATION_TOKEN_UNAVAILABLE');
});
it('denies a replaced credential before transport', async () => {
  const path = await fixture();
  const provider = new ShortLivedFileTokenProvider(path, Date.now() + 600_000);
  const token = await provider.getToken();
  await writeFile(path, 'replacement-synthetic-token');
  await expect(provider.validateToken(token)).rejects.toThrow('VERIFICATION_TOKEN_UNAVAILABLE');
});
it('rechecks the file for every use rather than retaining a removed credential', async () => {
  const path = await fixture();
  const provider = new ShortLivedFileTokenProvider(path, Date.now() + 600_000);
  await provider.getToken();
  await rm(path);
  await expect(provider.getToken()).rejects.toThrow('VERIFICATION_TOKEN_UNAVAILABLE');
});
