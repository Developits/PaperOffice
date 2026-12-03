import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { queryOne } from './db.js';
import { hmacToken } from '../security/hmac.js';

type Queryable = Pool | PoolClient;

export interface IssuedUploadToken {
  readonly id: string;
  readonly rawToken: string;
  readonly expiresAt: string;
}

export interface ResolvedUploadToken {
  readonly id: string;
  readonly applicationId: string;
  readonly contactId: string;
  readonly expiresAt: string;
}

export async function issueUploadToken(
  db: Queryable,
  input: {
    readonly applicationId: string;
    readonly contactId: string;
    readonly tokenKey: Buffer;
    readonly ttlDays: number;
    readonly now: string;
  },
): Promise<IssuedUploadToken> {
  const id = `utok:${randomUUID()}`;
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHmac = hmacToken(input.tokenKey, rawToken);
  const expiresAt = new Date(new Date(input.now).getTime() + input.ttlDays * 86_400_000).toISOString();
  await db.query(
    `INSERT INTO upload_tokens (id, application_id, contact_id, token_hmac, expires_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, input.applicationId, input.contactId, tokenHmac, expiresAt, input.now],
  );
  return { id, rawToken, expiresAt };
}

export async function rotateUploadToken(
  db: Queryable,
  input: {
    readonly applicationId: string;
    readonly contactId: string;
    readonly tokenKey: Buffer;
    readonly ttlDays: number;
    readonly now: string;
  },
): Promise<IssuedUploadToken> {
  await db.query(
    `UPDATE upload_tokens SET revoked_at = $2
     WHERE application_id = $1 AND revoked_at IS NULL`,
    [input.applicationId, input.now],
  );
  return issueUploadToken(db, input);
}

export async function resolveUploadToken(
  pool: Pool,
  input: { readonly rawToken: string; readonly tokenKey: Buffer; readonly now: string },
): Promise<ResolvedUploadToken | null> {
  if (!input.rawToken || input.rawToken.length < 16) return null;
  const tokenHmac = hmacToken(input.tokenKey, input.rawToken);
  const row = await queryOne<{
    id: string;
    application_id: string;
    contact_id: string;
    expires_at: Date;
  }>(
    pool,
    `UPDATE upload_tokens
     SET last_used_at = $2
     WHERE token_hmac = $1 AND revoked_at IS NULL AND expires_at > $2
     RETURNING id, application_id, contact_id, expires_at`,
    [tokenHmac, input.now],
  );
  if (!row) return null;
  return {
    id: row.id,
    applicationId: row.application_id,
    contactId: row.contact_id,
    expiresAt: row.expires_at.toISOString(),
  };
}

export async function createAdminSession(
  pool: Pool,
  input: { readonly tokenKey: Buffer; readonly ttlHours: number; readonly now: string },
): Promise<{ readonly id: string; readonly rawToken: string; readonly expiresAt: string }> {
  const id = `asess:${randomUUID()}`;
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHmac = hmacToken(input.tokenKey, rawToken);
  const expiresAt = new Date(new Date(input.now).getTime() + input.ttlHours * 3_600_000).toISOString();
  await pool.query(
    `INSERT INTO admin_sessions (id, token_hmac, expires_at, created_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $4)`,
    [id, tokenHmac, expiresAt, input.now],
  );
  return { id, rawToken, expiresAt };
}

export async function resolveAdminSession(
  pool: Pool,
  input: { readonly rawToken: string; readonly tokenKey: Buffer; readonly now: string },
): Promise<boolean> {
  if (!input.rawToken || input.rawToken.length < 16) return false;
  const tokenHmac = hmacToken(input.tokenKey, input.rawToken);
  const row = await queryOne<{ id: string }>(
    pool,
    `UPDATE admin_sessions
     SET last_seen_at = $2
     WHERE token_hmac = $1 AND revoked_at IS NULL AND expires_at > $2
     RETURNING id`,
    [tokenHmac, input.now],
  );
  return row !== null;
}

export async function revokeAdminSession(
  pool: Pool,
  input: { readonly rawToken: string; readonly tokenKey: Buffer; readonly now: string },
): Promise<void> {
  if (!input.rawToken) return;
  const tokenHmac = hmacToken(input.tokenKey, input.rawToken);
  await pool.query(
    `UPDATE admin_sessions SET revoked_at = $2 WHERE token_hmac = $1 AND revoked_at IS NULL`,
    [tokenHmac, input.now],
  );
}
