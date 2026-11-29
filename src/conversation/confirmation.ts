import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { hmacToken } from '../security/hmac.js';
import { encryptField, decryptField } from '../security/encryption.js';
import { withTransaction, type Queryable } from '../repositories/db.js';

export async function extractionWarnings(db: Queryable, extractionId: string | null, key: Buffer): Promise<string[]> {
  if (!extractionId) return ['HISTORICAL_WARNINGS_NOT_CAPTURED'];
  const row = (await db.query<{ cipher_warnings: string | null }>('SELECT cipher_warnings FROM extractions WHERE id=$1', [extractionId])).rows[0];
  if (!row?.cipher_warnings) return ['HISTORICAL_WARNINGS_NOT_CAPTURED'];
  const warnings: unknown = JSON.parse(decryptField(row.cipher_warnings, key));
  if (!Array.isArray(warnings) || !warnings.every(w => typeof w === 'string')) throw new Error('EXTRACTION_WARNINGS_INVALID');
  return warnings;
}
import { maskPassport } from '../security/redaction.js';

export interface ReviewConfirmation {
  readonly id: string;
  readonly token: string;
  readonly revision: number;
  readonly preview: Record<string, unknown>;
}

export interface OpenReviewInput {
  readonly applicationId: string;
  readonly documentId: string;
  readonly extractionId: string;
  readonly contactId: string;
  readonly revision: number;
  readonly snapshot: Record<string, unknown>;
  readonly tokenKey: Buffer;
  readonly fieldKey: Buffer;
  readonly now: string;
  readonly ttlSeconds: number;
}

function tokenFor(tokenKey: Buffer, id: string, revision: number): string {
  return hmacToken(tokenKey, `${id}:${revision}`);
}

function equal(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function maskPreview(snapshot: Record<string, unknown>): Record<string, unknown> {
  const preview: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(snapshot)) {
    if (key.toLowerCase().includes('passport') && typeof value === 'string') {
      preview[key] = maskPassport(value);
    } else if (['nid_number', 'visa_number', 'trc_number'].includes(key.toLowerCase())) {
      preview[key] = '••••[REDACTED]';
    } else {
      preview[key] = value;
    }
  }
  return preview;
}

export async function openReviewConfirmation(
  pool: Pool,
  input: OpenReviewInput,
): Promise<ReviewConfirmation> {
  return withTransaction(pool, async (client) => {
    await client.query(
      `UPDATE confirmations SET status='CANCELLED', resolved_at=$2
       WHERE contact_id=$1 AND status='OPEN'`, [input.contactId, input.now],
    );
    const id = `review:${randomUUID()}`;
    const token = tokenFor(input.tokenKey, id, input.revision);
    await client.query(
      `INSERT INTO confirmations
         (id, application_id, document_id, extraction_id, document_revision, contact_id,
          token_hmac, status, cipher_approved_snapshot, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,$10)`,
      [id, input.applicationId, input.documentId, input.extractionId, input.revision,
        input.contactId, token, encryptField(JSON.stringify(input.snapshot), input.fieldKey, 1),
        new Date(new Date(input.now).getTime() + input.ttlSeconds * 1000).toISOString(), input.now],
    );
    return { id, token, revision: input.revision, preview: maskPreview(input.snapshot) };
  });
}

export async function editReviewConfirmation(
  pool: Pool,
  input: {
    readonly confirmationId: string; readonly contactId: string; readonly token: string;
    readonly edits: Record<string, unknown>; readonly tokenKey: Buffer; readonly fieldKey: Buffer;
    readonly now: string; readonly ttlSeconds: number;
  },
): Promise<ReviewConfirmation | null> {
  return withTransaction(pool, async (client) => {
    const current = await client.query<{
      application_id: string; document_id: string; extraction_id: string;
      document_revision: number; token_hmac: string; cipher_approved_snapshot: string; expires_at: Date;
    }>(
      `SELECT application_id, document_id, extraction_id, document_revision, token_hmac,
              cipher_approved_snapshot, expires_at
       FROM confirmations WHERE id=$1 AND contact_id=$2 AND status='OPEN' FOR UPDATE`,
      [input.confirmationId, input.contactId],
    );
    const row = current.rows[0];
    if (!row || !equal(row.token_hmac, input.token) || row.expires_at <= new Date(input.now)) return null;

    const snapshot = JSON.parse(decryptField(row.cipher_approved_snapshot, input.fieldKey)) as Record<string, unknown>;
    const edited = { ...snapshot, ...input.edits };
    const revision = row.document_revision + 1;
    await client.query(
      `UPDATE confirmations SET status='CANCELLED', resolved_at=$2 WHERE id=$1`,
      [input.confirmationId, input.now],
    );
    const id = `review:${randomUUID()}`;
    const token = tokenFor(input.tokenKey, id, revision);
    await client.query(
      `INSERT INTO confirmations
         (id, application_id, document_id, extraction_id, document_revision, contact_id,
          token_hmac, status, cipher_approved_snapshot, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,$10)`,
      [id, row.application_id, row.document_id, row.extraction_id, revision, input.contactId,
        token, encryptField(JSON.stringify(edited), input.fieldKey, 1),
        new Date(new Date(input.now).getTime() + input.ttlSeconds * 1000).toISOString(), input.now],
    );
    return { id, token, revision, preview: maskPreview(edited) };
  });
}

export async function resolveReviewConfirmation(
  pool: Pool,
  input: {
    readonly confirmationId: string; readonly contactId: string; readonly token: string;
    readonly tokenKey: Buffer; readonly now: string;
  },
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const row = await client.query<{
      token_hmac: string; expires_at: Date; application_id: string; document_id: string;
      document_revision: number;
    }>(
      `SELECT token_hmac, expires_at, application_id, document_id, document_revision
       FROM confirmations WHERE id=$1 AND contact_id=$2 AND status='OPEN' FOR UPDATE`,
      [input.confirmationId, input.contactId],
    );
    const current = row.rows[0];
    if (!current || !equal(current.token_hmac, input.token) || current.expires_at <= new Date(input.now)) {
      return false;
    }
    await client.query(
      `UPDATE confirmations SET status='CONFIRMED', resolved_at=$2 WHERE id=$1`,
      [input.confirmationId, input.now],
    );
    await client.query(
      `INSERT INTO sync_jobs
         (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint,
          created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'QUEUED','CONFIRMED',$6,$6)
       ON CONFLICT (confirmation_id) DO NOTHING`,
      [`sync:${input.confirmationId}`, current.application_id, current.document_id,
        input.confirmationId, current.document_revision, input.now],
    );
    return true;
  });
}
