import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { DrivePort } from '../adapters/google-port.js';

const MAGIC = Buffer.from('POBK1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function encryptBackupBytes(plaintext: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error('BACKUP_KEY_LENGTH_INVALID');
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, encrypted]);
}

export function decryptBackupBytes(payload: Buffer, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error('BACKUP_KEY_LENGTH_INVALID');
  if (payload.length < MAGIC.length + IV_BYTES + TAG_BYTES || !payload.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('BACKUP_FORMAT_INVALID');
  }
  const iv = payload.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
  const tag = payload.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
  const body = payload.subarray(MAGIC.length + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

// Deletes local backup archives older than retentionDays while always keeping at least minKeep newest files.
export async function pruneOldBackups(
  dir: string,
  retentionDays: number,
  options: { readonly nowMs?: number; readonly minKeep?: number } = {},
): Promise<string[]> {
  const nowMs = options.nowMs ?? Date.now();
  const minKeep = Math.max(1, options.minKeep ?? 2);
  const cutoffMs = nowMs - retentionDays * 86_400_000;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/^paperoffice-.*\.sql\.enc$/.test(entry.name) && !/^db-.*\.aesgcm$/.test(entry.name)) continue;
    const fullPath = join(dir, entry.name);
    const info = await stat(fullPath);
    files.push({ name: entry.name, fullPath, mtimeMs: info.mtimeMs });
  }
  // Sort newest first so the most recent archives are always preserved.
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const deleted: string[] = [];
  for (let i = minKeep; i < files.length; i += 1) {
    const file = files[i]!;
    if (file.mtimeMs < cutoffMs) {
      await unlink(file.fullPath);
      deleted.push(file.name);
    }
  }
  return deleted;
}

// Uploads an already AES-256-GCM encrypted backup blob into a restricted Google Drive folder
// and verifies exact byte size readback. Decryption keys are never uploaded.
export async function uploadEncryptedBackupToDrive(
  drive: DrivePort,
  input: { readonly folderId: string; readonly filename: string; readonly encryptedBytes: Buffer },
): Promise<{ readonly fileId: string; readonly byteSize: number }> {
  const folderId = input.folderId.trim();
  if (folderId.length === 0) throw new Error('BACKUP_DRIVE_FOLDER_ID_REQUIRED');
  if (input.encryptedBytes.length < MAGIC.length + IV_BYTES + TAG_BYTES
      || !input.encryptedBytes.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('BACKUP_MUST_BE_ENCRYPTED_BEFORE_UPLOAD');
  }
  const fileId = await drive.generateId();
  const uploaded = await drive.upload(
    fileId,
    input.filename,
    folderId,
    input.encryptedBytes.length,
    input.encryptedBytes,
    'application/octet-stream',
  );
  const verified = await drive.get(uploaded.id);
  if (!verified || verified.size !== input.encryptedBytes.length) {
    throw new Error('BACKUP_DRIVE_READBACK_MISMATCH');
  }
  return { fileId: uploaded.id, byteSize: verified.size };
}
