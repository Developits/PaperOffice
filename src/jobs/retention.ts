import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { StagingStorage } from '../adapters/storage.js';
import { withTransaction } from '../repositories/db.js';
import { reconcileStaging } from '../repositories/staging-quota.js';
import { hmacToken } from '../security/hmac.js';
import { encryptField } from '../security/encryption.js';

export interface RetentionConfig {
  readonly now: Date;
  readonly tempRetentionDays: number;
  readonly postSyncRetentionHours: number;
  readonly orphanBufferDays: number;
  readonly tokenKey?: Buffer;
  readonly fieldKey?: Buffer;
}

export interface RetentionOutcome {
  expired: number;
  postSyncDeleted: number;
  orphans: number;
  reissuedAdminRequests?: number;
}

export async function runRetentionSweep(
  pool: Pool,
  storage: StagingStorage,
  config: RetentionConfig,
): Promise<RetentionOutcome> {
  const outcome: RetentionOutcome = {
    expired: 0,
    postSyncDeleted: 0,
    orphans: 0,
    ...(config.tokenKey !== undefined && config.fieldKey !== undefined ? { reissuedAdminRequests: 0 } : {}),
  };
  const nowIso = config.now.toISOString();

  // 1. Expire abandoned temporary originals (temporary_expires_at is already set to created_at + tempRetentionDays).
  const abandoned = await pool.query<{
    part_id: string; document_id: string; application_id: string; staging_key: string; category: string | null;
  }>(
    `SELECT dp.id AS part_id, dp.document_id, d.application_id, dp.staging_key, d.category
     FROM document_parts dp
     JOIN documents d ON d.id=dp.document_id
     WHERE dp.staging_key IS NOT NULL AND dp.temporary_expires_at IS NOT NULL
       AND dp.temporary_expires_at <= $1
       AND d.state IN ('STAGED','AWAITING_CONFIRMATION','DEFERRED','EXPIRED','NEEDS_REUPLOAD','CONFIRMED')
       AND NOT EXISTS (
         SELECT 1 FROM sync_jobs sj
         WHERE sj.document_id=d.id AND sj.state IN ('QUEUED','RUNNING','RETRY','SENDING')
       )`, [config.now],
  );
  for (const row of abandoned.rows) {
    await storage.delete(row.staging_key);
    await withTransaction(pool, async (client) => {
      await client.query(
        `UPDATE document_parts SET staging_key=NULL WHERE id=$1`, [row.part_id],
      );
      await client.query(
        `UPDATE documents SET state='EXPIRED', updated_at=$2 WHERE id=$1`, [row.document_id, nowIso],
      );
      await client.query(
        `UPDATE confirmations SET status='EXPIRED', resolved_at=$2
         WHERE document_id=$1 AND status='OPEN'`, [row.document_id, nowIso],
      );
      await client.query(
        `INSERT INTO audit_events (id,application_id,actor_kind,action,object_id,result_code,event_at)
         VALUES ($1,$2,'SYSTEM','TEMP_EXPIRED',$3,'EXPIRED',$4)`,
        [`audit:${randomUUID()}`, row.application_id, row.document_id, nowIso],
      );
    });
    outcome.expired += 1;
  }

  // 2. Delete post-sync temporary staging files after verified receipt and retention window.
  const syncCutoff = new Date(config.now.getTime() - config.postSyncRetentionHours * 3_600_000);
  const saved = await pool.query<{ part_id: string; staging_key: string }>(
    `SELECT dp.id AS part_id, dp.staging_key FROM document_parts dp
     JOIN documents d ON d.id=dp.document_id
     WHERE d.state='SAVED' AND d.saved_at <= $1 AND dp.staging_key IS NOT NULL`, [syncCutoff],
  );
  for (const row of saved.rows) {
    await storage.delete(row.staging_key);
    await pool.query('UPDATE document_parts SET staging_key=NULL WHERE id=$1', [row.part_id]);
    outcome.postSyncDeleted += 1;
  }

  // Derivative ciphertext follows the original's expiry/saved receipt lifetime.
  // Unlink before clearing references; repeat deletion is idempotent after a crash.
  const derivatives = await pool.query<{ id: string; ocr_staging_key: string | null; result_staging_key: string | null }>(
    `SELECT e.id,e.ocr_staging_key,e.result_staging_key FROM extractions e JOIN documents d ON d.id=e.document_id
     WHERE (e.ocr_staging_key IS NOT NULL OR e.result_staging_key IS NOT NULL)
       AND (d.state IN ('EXPIRED','NEEDS_REUPLOAD') OR (d.state='SAVED' AND d.saved_at<=$1))
       AND NOT EXISTS (SELECT 1 FROM sync_jobs s WHERE s.document_id=d.id AND s.state IN ('QUEUED','RUNNING','RETRY','SENDING'))`, [syncCutoff]);
  for (const row of derivatives.rows) {
    if (row.ocr_staging_key) await storage.delete(row.ocr_staging_key);
    if (row.result_staging_key) await storage.delete(row.result_staging_key);
    await pool.query('UPDATE extractions SET ocr_staging_key=NULL,result_staging_key=NULL WHERE id=$1', [row.id]);
  }

  // 3. Reissue expired PENDING owner_assignment_requests WITHOUT releasing the student silence gate.
  if (config.tokenKey !== undefined && config.fieldKey !== undefined) {
    const expiredRequests = await pool.query<{
      id: string; application_id: string; passport_document_id: string; passport_revision: number;
    }>(
      `SELECT oar.id, oar.application_id, oar.passport_document_id, oar.passport_revision
       FROM owner_assignment_requests oar
       JOIN applications a ON a.id = oar.application_id
       WHERE oar.state='PENDING' AND oar.expires_at <= $1
         AND a.status='AWAITING_OWNER_APPROVAL'`,
      [config.now],
    );
    const admin = await pool.query<{ contact_id: string }>(
      `SELECT contact_id FROM admin_principals WHERE role='ADMIN' AND active=1 ORDER BY created_at LIMIT 1`,
    );
    const adminContactId = admin.rows[0]?.contact_id;
    for (const req of expiredRequests.rows) {
      await withTransaction(pool, async (client) => {
        await client.query(
          `UPDATE owner_assignment_requests SET state='EXPIRED' WHERE id=$1 AND state='PENDING'`,
          [req.id],
        );
        const nextRev = req.passport_revision + 1;
        const newId = `ownerreq:${req.application_id}:${nextRev}`;
        const newToken = hmacToken(config.tokenKey!, `${newId}:${nextRev}`);
        const newExpiry = new Date(config.now.getTime() + 7 * 86_400_000).toISOString();
        await client.query(
          `INSERT INTO owner_assignment_requests
             (id, application_id, passport_document_id, passport_revision, token_hmac, state, created_at, expires_at)
           VALUES ($1,$2,$3,$4,$5,'PENDING',$6,$7)`,
          [newId, req.application_id, req.passport_document_id, nextRev, newToken, nowIso, newExpiry],
        );
        if (adminContactId !== undefined) {
          await client.query(
            `INSERT INTO outbox
               (id, idempotency_key, contact_id, application_id, message_kind, recipient_role,
                cipher_minimal_payload, state, created_at, updated_at)
             VALUES ($1,$2,$3,$4,'OWNER_ASSIGNMENT','ADMIN',$5,'QUEUED',$6,$6)
             ON CONFLICT (idempotency_key) DO NOTHING`,
            [
              `outbox:reissue:${newId}`,
              `admin:${newId}`,
              adminContactId,
              req.application_id,
              encryptField(
                `Reissued owner approval for ${req.application_id}: APPROVE ${newId} ${newToken} Mukter | Own`,
                config.fieldKey!,
                1,
              ),
              nowIso,
            ],
          );
        }
        await client.query(
          `INSERT INTO audit_events (id,application_id,actor_kind,action,object_id,result_code,event_at)
           VALUES ($1,$2,'SYSTEM','OWNER_REQUEST_REISSUED',$3,'PENDING',$4)`,
          [`audit:reissue:${randomUUID()}`, req.application_id, newId, nowIso],
        );
      });
      outcome.reissuedAdminRequests = (outcome.reissuedAdminRequests ?? 0) + 1;
    }
  }

  // 4. Orphan sweep backstop for unreferenced staging objects past buffer age.
  const referenced = await pool.query<{ staging_key: string }>(
    `SELECT staging_key FROM document_parts WHERE staging_key IS NOT NULL
     UNION SELECT ocr_staging_key FROM extractions WHERE ocr_staging_key IS NOT NULL
     UNION SELECT result_staging_key FROM extractions WHERE result_staging_key IS NOT NULL`,
  );
  const keys = new Set(referenced.rows.map((row) => row.staging_key));
  for (const object of await storage.listWithAge()) {
    const ageDays = (config.now.getTime() - object.modifiedAtMs) / 86_400_000;
    if (!keys.has(object.key) && ageDays > config.orphanBufferDays) {
      await storage.delete(object.key);
      outcome.orphans += 1;
    }
  }
  await reconcileStaging(pool, storage);
  return outcome;
}
