import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.js';
import { loadKeyFile } from '../src/security/keys.js';
import { DriveRestAdapter } from '../src/adapters/drive-rest.js';
import {
  loadServiceAccountProvider, RefreshTokenProvider, type TokenProvider,
} from '../src/adapters/google-auth.js';
import {
  encryptBackupBytes, pruneOldBackups, uploadEncryptedBackupToDrive,
} from '../src/runtime/backup.js';

const execFileAsync = promisify(execFile);

try { process.loadEnvFile('.env'); } catch { /* environment supplied externally */ }

const config = loadConfig();
const key = await loadKeyFile(config.FIELD_ENCRYPTION_KEY_FILE, config.ENVIRONMENT);
const dest = config.BACKUP_DESTINATION;
await mkdir(dest, { recursive: true, mode: 0o700 });

const { stdout } = await execFileAsync('pg_dump', ['--format=plain', '--no-owner', config.DATABASE_URL], {
  maxBuffer: 256 * 1024 * 1024,
});

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const filename = `paperoffice-${stamp}.sql.enc`;
const outPath = join(dest, filename);
const payload = encryptBackupBytes(Buffer.from(stdout, 'utf8'), key);
await writeFile(outPath, payload, { mode: 0o600 });
console.log(`encrypted backup written: ${outPath} (${payload.length} bytes)`);

if (config.BACKUP_DRIVE_FOLDER_ID.trim().length > 0) {
  let workspaceTokens: TokenProvider;
  if (config.GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE.length > 0) {
    const refreshToken = (await readFile(config.GOOGLE_WORKSPACE_REFRESH_TOKEN_FILE, 'utf8')).trim();
    workspaceTokens = new RefreshTokenProvider({
      tokenUrl: 'https://oauth2.googleapis.com/token',
      clientId: config.GOOGLE_WORKSPACE_CLIENT_ID,
      clientSecret: config.GOOGLE_WORKSPACE_CLIENT_SECRET,
      refreshToken,
    });
  } else if (config.GOOGLE_APPLICATION_CREDENTIALS_FILE.length > 0) {
    workspaceTokens = await loadServiceAccountProvider(
      config.GOOGLE_APPLICATION_CREDENTIALS_FILE,
      ['https://www.googleapis.com/auth/drive'],
    );
  } else {
    throw new Error('GOOGLE_CREDENTIALS_REQUIRED_FOR_DRIVE_BACKUP');
  }
  const drive = new DriveRestAdapter({
    baseUrl: 'https://www.googleapis.com/drive/v3',
    uploadBaseUrl: 'https://www.googleapis.com',
    tokens: workspaceTokens,
  });
  const receipt = await uploadEncryptedBackupToDrive(drive, {
    folderId: config.BACKUP_DRIVE_FOLDER_ID,
    filename,
    encryptedBytes: payload,
  });
  console.log(`encrypted backup uploaded to Google Drive: id=${receipt.fileId} (${receipt.byteSize} bytes)`);
}

const pruned = await pruneOldBackups(dest, config.BACKUP_RETENTION_DAYS);
if (pruned.length > 0) {
  console.log(`pruned ${pruned.length} expired local backup(s)`);
}
