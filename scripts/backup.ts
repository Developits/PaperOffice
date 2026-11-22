import { execFile } from 'node:child_process';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.js';
import { loadKeyFile } from '../src/security/keys.js';

const execFileAsync = promisify(execFile);

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const key = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const dest = config.BACKUP_DESTINATION;
await mkdir(dest, { recursive: true, mode: 0o700 });

const { stdout } = await execFileAsync('pg_dump', ['--format=plain', '--no-owner', config.DATABASE_URL], {
  maxBuffer: 256 * 1024 * 1024,
});

const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', key, iv);
const encrypted = Buffer.concat([cipher.update(Buffer.from(stdout, 'utf8')), cipher.final()]);
const tag = cipher.getAuthTag();

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outPath = join(dest, `paperoffice-${stamp}.sql.enc`);
const payload = Buffer.concat([Buffer.from('POBK1', 'ascii'), iv, tag, encrypted]);
await writeFile(outPath, payload, { mode: 0o600 });
console.log(`encrypted backup written: ${outPath} (${payload.length} bytes)`);
