import { statfs } from 'node:fs/promises';
import { ProviderHttpError } from '../adapters/http.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { defaultStagingQuotas, reserveStaging, releaseStaging, finalizeStaging, type StagingQuotaLimits } from '../repositories/staging-quota.js';
import { validateMedia, type MediaProvider, type MediaValidation } from '../adapters/media.js';
import type { StagingStorage } from '../adapters/storage.js';
import type { FileScanner } from '../security/scanner.js';
import { withTransaction } from '../repositories/db.js';
import { notifyPortalUpdate } from '../runtime/portal-events.js';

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
  quota?: { root: string; limits: StagingQuotaLimits },
): Promise<StageMediaOutcome> {
  if (!quota) return stageMediaBytes(pool, storage, provider, storageKey, limits, input, scanner);
  const existing = await pool.query<{ staging_key: string; byte_size: string; sha256: string; state: string }>(
    `SELECT p.staging_key,p.byte_size,p.sha256,d.state FROM document_parts p JOIN documents d ON d.id=p.document_id
     WHERE d.id=$1 AND d.application_id=$2 AND p.part_code='SINGLE' AND p.scan_status='PASSED'
     AND p.staging_key IS NOT NULL AND d.state IN ('STAGED','STAFF_REVIEW')`, [input.documentId,input.applicationId]);
  const prior = existing.rows[0];
  if (prior && await storage.exists(prior.staging_key)) return { ok: prior.state === 'STAGED', stagingKey: prior.staging_key,
    byteSize: Number(prior.byte_size), sha256: prior.sha256, ...(prior.state === 'STAFF_REVIEW' ? { reason: 'CROSS_APP_DUPLICATE' } : {}) };
  const source = await pool.query<{ contact_id: string }>(`SELECT i.contact_id FROM documents d JOIN inbound_messages i ON i.id=d.source_message_id WHERE d.id=$1 AND d.application_id=$2`, [input.documentId, input.applicationId]);
  const contactId = source.rows[0]?.contact_id;
  if (!contactId) throw new Error('STAGING_CONTACT_REQUIRED');
  const reservation = await reserveStaging(pool, quota.root, quota.limits ?? defaultStagingQuotas, {
    contactId, bytes: limits.maxBytes + 28, key: `drafts/${input.applicationId}/${input.documentId}/${randomUUID()}/original.bin`,
  });
  // Exceptions retain their charge: the reconciler removes any partial/orphan
  // before release. A normal pre-write rejection can release immediately.
  const result = await stageMediaBytes(pool, storage, provider, storageKey, limits, input, scanner, { ...reservation, quota });
  if (!result.stagingKey) await releaseStaging(pool, reservation.id);
  return result;
}

async function stageMediaBytes(
  pool: Pool, storage: StagingStorage, provider: MediaProvider, storageKey: Buffer,
  limits: { readonly maxBytes: number; readonly maxPages: number }, input: StageMediaInput, scanner?: FileScanner,
  reservation?: { id: string; key: string; quota: { root: string; limits: StagingQuotaLimits } },
): Promise<StageMediaOutcome> {
  const resolution = await provider.resolve(input.mediaId);
  let downloaded;
  try { downloaded = await provider.download(resolution, limits); }
  catch (error) {
    if (!(error instanceof ProviderHttpError) || error.message !== 'MEDIA_DOWNLOAD_OVERSIZE') throw error;
    await withTransaction(pool, async (client) => {
      await client.query("UPDATE documents SET state='QUARANTINED', last_error_code='OVERSIZE', updated_at=$2 WHERE id=$1", [input.documentId, input.now]);
      await client.query("UPDATE document_parts SET scan_status='QUARANTINED' WHERE document_id=$1", [input.documentId]);
      await client.query(
        `UPDATE inbound_messages SET processing_state='QUARANTINED'
         WHERE id = COALESCE((SELECT source_message_id FROM documents WHERE id=$1), $2)`,
        [input.documentId, input.mediaId],
      );
    });
    await notifyPortalUpdate(pool, input.applicationId);
    return { ok: false, reason: 'OVERSIZE' };
  }
  const asset = downloaded.mimeType === 'application/octet-stream' && input.hintMimeType
    ? { ...downloaded, mimeType: input.hintMimeType }
    : downloaded;
  const validation: MediaValidation = validateMedia(asset, limits);
  if (!validation.ok) {
    await withTransaction(pool, async (client) => {
      await client.query(
        `UPDATE inbound_messages SET processing_state='QUARANTINED'
         WHERE id = COALESCE((SELECT source_message_id FROM documents WHERE id=$1), $2)`,
        [input.documentId, input.mediaId],
      );
      await client.query(
        `UPDATE documents SET state='QUARANTINED', last_error_code=$3, updated_at=$2 WHERE id=$1`,
        [input.documentId, input.now, validation.reason ?? 'UNKNOWN'],
      );
      await client.query(
        `UPDATE document_parts SET scan_status='QUARANTINED' WHERE document_id=$1`,
        [input.documentId],
      );
    });
    await notifyPortalUpdate(pool, input.applicationId);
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
          `UPDATE documents SET state='QUARANTINED', last_error_code=$3, updated_at=$2 WHERE id=$1`,
          [input.documentId, input.now, scanResult.reason ?? 'SCAN_QUARANTINED'],
        );
        await client.query(
          `UPDATE document_parts SET scan_status='QUARANTINED' WHERE document_id=$1`,
          [input.documentId],
        );
      });
      await notifyPortalUpdate(pool, input.applicationId);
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

  const stagingKey = reservation?.key ?? `drafts/${input.applicationId}/${input.documentId}/1/original.bin`;
  let stored = { byteSize: asset.bytes.length, sha256 };

  const retentionDays = input.tempRetentionDays ?? 7;
  const tempExpiresAt = new Date(new Date(input.now).getTime() + retentionDays * 86_400_000).toISOString();

  const commit = reservation
    ? (work: Parameters<typeof withTransaction>[1]) => finalizeStaging(pool, reservation.id, work)
    : (work: Parameters<typeof withTransaction>[1]) => withTransaction(pool, work);
  await commit(async (client) => {
    if (reservation) {
      const disk = await statfs(reservation.quota.root, { bigint: true });
      const pending = await client.query<{ bytes: string }>("SELECT COALESCE(sum(reserved_bytes),0)::text AS bytes FROM staging_reservations WHERE state='PENDING'");
      if (disk.bavail * disk.bsize < BigInt(reservation.quota.limits.minFreeBytes) + BigInt(pending.rows[0]!.bytes)) throw new Error('STAGING_DISK_RESERVE');
    }
    stored = await storage.put(stagingKey, asset.bytes, storageKey);
    if (stored.byteSize !== asset.bytes.length) throw new Error('STAGING_SIZE_MISMATCH');
    const docState = crossAppDup ? 'STAFF_REVIEW' : 'STAGED';
    await client.query(
      `UPDATE inbound_messages SET processing_state=$3
       WHERE id = COALESCE((SELECT source_message_id FROM documents WHERE id=$1), $2)`,
      [input.documentId, input.mediaId, docState],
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
