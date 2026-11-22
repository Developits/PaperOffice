import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { validateMedia, type MediaProvider, type MediaValidation } from '../adapters/media.js';
import type { StagingStorage } from '../adapters/storage.js';
import type { FileScanner } from '../security/scanner.js';
import { withTransaction } from '../repositories/db.js';

export interface StageMediaInput {
  readonly mediaId: string;
  readonly applicationId: string;
  readonly documentId: string;
  readonly now: string;
  readonly tempRetentionDays?: number;
  readonly expectedSha256?: string;
  readonly hintMimeType?: string;
}

export interface StageMediaOutcome {
  readonly ok: boolean;
  readonly reason?: string;
  readonly stagingKey?: string;
  readonly byteSize?: number;
  readonly sha256?: string;
  readonly pageCount?: number;
  readonly duplicateKind?: 'SAME_APP' | 'CROSS_APP';
}

export async function stageMedia(
  pool: Pool,
  storage: StagingStorage,
  provider: MediaProvider,
  storageKey: Buffer,
  limits: { readonly maxBytes: number; readonly maxPages: number },
  input: StageMediaInput,
  scanner?: FileScanner,
): Promise<StageMediaOutcome> {
  const resolution = await provider.resolve(input.mediaId);
  const downloaded = await provider.download(resolution);
  const asset = downloaded.mimeType === 'application/octet-stream' && input.hintMimeType
    ? { ...downloaded, mimeType: input.hintMimeType }
    : downloaded;
  const validation: MediaValidation = validateMedia(asset, limits);
  if (!validation.ok) {
    await withTransaction(pool, async (client) => {
      await client.query(
        `UPDATE inbound_messages SET processing_state='QUARANTINED' WHERE id=$1`,
        [input.mediaId],
      );
      await client.query(
        `UPDATE documents SET state='QUARANTINED', updated_at=$2 WHERE id=$1`,
        [input.documentId, input.now],
      );
      await client.query(
        `UPDATE document_parts SET scan_status='QUARANTINED' WHERE document_id=$1 AND part_code='SINGLE'`,
        [input.documentId],
      );
    });
    return { ok: false, reason: validation.reason ?? 'UNKNOWN' };
  }

  // Fail closed when a scanner is configured and reports quarantine or unavailability.
  if (scanner !== undefined) {
    const scanResult = await scanner.scan(asset.bytes, asset.mimeType);
    if (scanResult.status !== 'PASSED') {
      await withTransaction(pool, async (client) => {
        await client.query(
          `UPDATE inbound_messages SET processing_state='QUARANTINED' WHERE id=$1`,
          [input.mediaId],
        );
        await client.query(
          `UPDATE documents SET state='QUARANTINED', updated_at=$2 WHERE id=$1`,
          [input.documentId, input.now],
        );
        await client.query(
          `UPDATE document_parts SET scan_status='QUARANTINED' WHERE document_id=$1 AND part_code='SINGLE'`,
          [input.documentId],
        );
      });
      return { ok: false, reason: scanResult.reason ?? 'SCAN_QUARANTINED' };
    }
  }

  const sha256 = createHash('sha256').update(asset.bytes).digest('hex');
  if (input.expectedSha256 !== undefined && input.expectedSha256.length > 0) {
    const expectedHex = /^[0-9a-f]{64}$/i.test(input.expectedSha256)
      ? input.expectedSha256.toLowerCase()
      : Buffer.from(input.expectedSha256, 'base64').toString('hex');
    if (expectedHex !== sha256) {
      return { ok: false, reason: 'CHECKSUM_MISMATCH' };
    }
  }

  // Duplicate hash detection: cross-application identical files route to staff review (no disclosure).
  const dup = await pool.query<{ application_id: string; document_id: string }>(
    `SELECT d.application_id, d.id AS document_id
     FROM document_parts dp
     JOIN documents d ON d.id = dp.document_id
     WHERE dp.sha256 = $1 AND d.id <> $2
     LIMIT 1`,
    [sha256, input.documentId],
  );
  const crossAppDup = dup.rows[0] !== undefined && dup.rows[0].application_id !== input.applicationId;
  const sameAppDup = dup.rows[0] !== undefined && dup.rows[0].application_id === input.applicationId;

  const stagingKey = `drafts/${input.applicationId}/${input.documentId}/1/original.bin`;
  const stored = await storage.put(stagingKey, asset.bytes, storageKey);
  if (stored.byteSize !== asset.bytes.length) throw new Error('STAGING_SIZE_MISMATCH');

  const retentionDays = input.tempRetentionDays ?? 7;
  const tempExpiresAt = new Date(new Date(input.now).getTime() + retentionDays * 86_400_000).toISOString();

  await withTransaction(pool, async (client) => {
    const docState = crossAppDup ? 'STAFF_REVIEW' : 'STAGED';
    await client.query(
      `UPDATE inbound_messages SET processing_state=$2 WHERE id=$1`,
      [input.mediaId, docState],
    );
    await client.query(
      `UPDATE documents SET state=$2, updated_at=$3 WHERE id=$1`,
      [input.documentId, docState, input.now],
    );
    await client.query(
      `UPDATE document_parts
       SET mime_type=$2, byte_size=$3, sha256=$4, staging_key=$5, scan_status='PASSED',
           temporary_expires_at=$6
       WHERE document_id=$1 AND part_code='SINGLE'`,
      [input.documentId, asset.mimeType, stored.byteSize, stored.sha256, stagingKey, tempExpiresAt],
    );
    if (crossAppDup) {
      await client.query(
        `INSERT INTO audit_events (id, application_id, actor_kind, action, object_id, result_code, event_at)
         VALUES ($1,$2,'SYSTEM','CROSS_APP_DUPLICATE_MEDIA',$3,'STAFF_REVIEW',$4)`,
        [`audit:dup:${randomUUID()}`, input.applicationId, input.documentId, input.now],
      );
    }
  });

  if (crossAppDup) {
    return {
      ok: false,
      reason: 'CROSS_APP_DUPLICATE',
      stagingKey,
      byteSize: stored.byteSize,
      sha256,
      pageCount: validation.pageCount,
      duplicateKind: 'CROSS_APP',
    };
  }

  return {
    ok: true,
    stagingKey,
    byteSize: stored.byteSize,
    sha256,
    pageCount: validation.pageCount,
    ...(sameAppDup ? { duplicateKind: 'SAME_APP' as const } : {}),
  };
}
