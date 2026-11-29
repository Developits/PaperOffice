import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type { TokenProvider } from './google-auth.js';

// Linux-only descriptor-relative traversal: no symlink component or pathname reopen.
export class ShortLivedFileTokenProvider implements TokenProvider {
  constructor(private readonly path: string, private readonly expiresAt: number) {}

  async validateToken(token: string): Promise<void> {
    if (await this.getToken() !== token) throw new Error('VERIFICATION_TOKEN_UNAVAILABLE');
  }

  async getToken(): Promise<string> {
    const handles: FileHandle[] = [];
    try {
      const now = Date.now();
      if (!Number.isFinite(this.expiresAt) || this.expiresAt <= now + 60_000
          || this.expiresAt > now + 3_600_000) throw new Error();
      const parts = this.path.split('/');
      if (parts.shift() !== '' || parts.some(p => !p || p === '.' || p === '..')) throw new Error();
      let dir = await open('/', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      handles.push(dir);
      for (const part of parts.slice(0, -1)) {
        dir = await open(`/proc/self/fd/${dir.fd}/${part}`, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        handles.push(dir);
        const stat = await dir.stat();
        // Ancestors may be root-owned; no writable untrusted ancestor except sticky temp roots.
        if (![0, process.getuid!()].includes(stat.uid)
            || ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0)) throw new Error();
      }
      const parent = await dir.stat();
      if (parent.uid !== process.getuid!() || (parent.mode & 0o7777) !== 0o700) throw new Error();
      const file = await open(`/proc/self/fd/${dir.fd}/${parts.at(-1)!}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      handles.push(file);
      const before = await file.stat();
      if (!before.isFile() || before.uid !== process.getuid!() || (before.mode & 0o7777) !== 0o600
          || before.nlink !== 1 || before.size < 1 || before.size > 8192
          || before.mtimeMs > now + 1000 || before.mtimeMs + 3_600_000 <= now + 60_000) throw new Error();
      const buffer = Buffer.alloc(8193);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const after = await file.stat();
      if (bytesRead !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs
          || after.ctimeMs !== before.ctimeMs) throw new Error();
      const token = buffer.subarray(0, bytesRead).toString('utf8').replace(/\n$/, '');
      if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error();
      return token;
    } catch {
      // Never expose the token, path or underlying filesystem error.
      throw new Error('VERIFICATION_TOKEN_UNAVAILABLE');
    } finally {
      await Promise.all(handles.map(handle => handle.close()));
    }
  }
}
