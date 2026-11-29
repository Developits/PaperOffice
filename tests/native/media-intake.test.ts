import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { withTransaction } from '../../src/repositories/db.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { insertInboundDocument } from '../../src/repositories/records.js';
import { MockMediaProvider, syntheticPdf } from '../../src/adapters/media.js';
import { EncryptedFilesystemStorage } from '../../src/adapters/storage.encrypted.js';
import { NativeScanner } from '../../src/security/scanner.js';
import { stageMedia } from '../../src/jobs/media.js';

const native = process.env['RUN_NATIVE_SCANNER'] === '1' ? it : it.skip;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAFElEQVR4nGP8//8/AwwwMSABFA4Aby0DAyMYAwQAAAAASUVORK5CYII=', 'base64');

native('runs actual intake through native scan, encrypted storage and isolated PostgreSQL without extraction or permanent writes', async () => {
  const { migratedPool, resetDomainData } = await import('../integration/helpers.js');
  const pool = await migratedPool();
  const root = await mkdtemp(join(tmpdir(), 'native-intake-'));
  const key = randomBytes(32);
  const now = '2026-11-26T00:00:00.000Z';
  const storage = new EncryptedFilesystemStorage(root);
  try {
    for (const mode of ['accepted', 'corrupt', 'oversize', 'scanner-unavailable', 'storage-unavailable'] as const) {
      await resetDomainData(pool);
      const contactId = await withTransaction(pool, (client) => findOrCreateContact(client, {
        waAddress: '15550000123', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
      }));
      await pool.query(`INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
        VALUES ('synthetic-native-app','AWAITING_OWNER_APPROVAL','en',$1,$1,$1)`, [now]);
      await withTransaction(pool, (client) => insertInboundDocument(client, {
        messageId: mode, contactId, applicationId: 'synthetic-native-app', documentId: mode,
        documentPartId: `part:${mode}`, category: null, stagingKey: `pending:${mode}`,
        byteSize: 0, sha256: '', mimeType: '', now,
      }));
      await pool.query("UPDATE documents SET state='RECEIVED' WHERE id=$1", [mode]);
      await pool.query("UPDATE document_parts SET scan_status='PENDING', staging_key=NULL WHERE document_id=$1", [mode]);
      await pool.query("UPDATE inbound_messages SET processing_state='RECEIVED' WHERE id=$1", [mode]);
      const provider = new MockMediaProvider(); // Only synthetic transport; scanner/storage/DB are real.
      provider.assets.set(mode, { bytes: mode === 'corrupt' ? syntheticPdf() : png,
        mimeType: mode === 'corrupt' ? 'application/pdf' : 'image/png' });
      const operation = stageMedia(pool, storage, provider, key,
        { maxBytes: mode === 'oversize' ? 4 : 1024 * 1024, maxPages: 2 },
        { mediaId: mode, applicationId: 'synthetic-native-app', documentId: mode, now },
        new NativeScanner({
          clamBinary: mode === 'scanner-unavailable' ? '/missing-clam' : process.env['CLAM_BINARY'] ?? 'clamdscan',
          minFreeBytes: mode === 'storage-unavailable' ? Number.MAX_SAFE_INTEGER : 64 * 1024 * 1024,
        }));
      const unavailable = mode === 'scanner-unavailable' || mode === 'storage-unavailable';
      if (unavailable) {
        await expect(operation).rejects.toThrow(mode === 'storage-unavailable' ? 'SCANNER_STORAGE_UNAVAILABLE' : 'SCANNER_UNAVAILABLE');
      } else {
        const outcome = await operation;
        expect(outcome.ok).toBe(mode === 'accepted');
        if (mode === 'accepted') {
          expect(await storage.read(outcome.stagingKey!, key)).toEqual(png);
          const onDisk = await import('node:fs/promises').then((fs) => fs.readFile(join(root, outcome.stagingKey!)));
          expect(onDisk.equals(png)).toBe(false);
          await storage.delete(outcome.stagingKey!);
        } else {
          expect(outcome.reason).toBe(mode === 'oversize' ? 'OVERSIZE' : 'PDF_VALIDATION_FAILED');
        }
      }
      const part = await pool.query('SELECT scan_status FROM document_parts WHERE document_id=$1', [mode]);
      expect(part.rows[0]?.scan_status).toBe(mode === 'accepted' ? 'PASSED' : unavailable ? 'PENDING' : 'QUARANTINED');
      expect(await storage.exists(`drafts/synthetic-native-app/${mode}/1/original.bin`)).toBe(false);
      for (const table of ['extractions', 'sync_jobs', 'sheet_rows', 'drive_folders', 'outbox']) {
        expect((await pool.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0]?.count).toBe(0);
      }
      expect((await pool.query('SELECT status FROM applications')).rows[0]?.status).toBe('AWAITING_OWNER_APPROVAL');
    }
    expect((await readdir(root)).filter((name) => name.startsWith('paperoffice-scan-'))).toEqual([]);
  } finally {
    await pool.end();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
