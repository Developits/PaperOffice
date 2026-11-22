import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleAdminMessage } from '../../src/conversation/admin.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { hmacToken } from '../../src/security/hmac.js';
import { encryptField } from '../../src/security/encryption.js';
import { withTransaction } from '../../src/repositories/db.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';
const requestId = 'ownerreq-1';
const tokenKey = key;
const token = hmacToken(tokenKey, `${requestId}:1`);

const ctx = {
  waHmacKey: key,
  fieldKey: key,
  keyVersion: 1,
  adminAllowlist: ['wa-admin'],
  tokenKey,
};

async function seed(): Promise<void> {
  await resetDomainData(pool);
  await withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO owners (id,code,display_name,drive_root_id) VALUES
       ('owner:mukter','Mukter','Mukter','root-m'),('owner:own','Own','Own','root-o')`,
    );
    const adminId = await findOrCreateContact(client, {
      waAddress: 'wa-admin', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
    });
    await client.query(
      `INSERT INTO admin_principals (contact_id,role,created_at) VALUES ($1,'ADMIN',$2)`, [adminId, now],
    );
    await client.query(
      `INSERT INTO applications
         (id,status,locale,last_activity_at,created_at,updated_at)
       VALUES ('app-1','AWAITING_OWNER_APPROVAL','bn',$1,$1,$1)`, [now],
    );
    await client.query(
      `INSERT INTO inbound_messages
         (id,contact_id,application_id,kind,received_at,processing_state,expires_at)
       VALUES ('msg-1',$2,'app-1','IMAGE',$1,'STAGED',$1)`, [now, adminId],
    );
    await client.query(
      `INSERT INTO documents (id,application_id,source_message_id,category,state,created_at,updated_at)
       VALUES ('doc-passport','app-1','msg-1','PASSPORT','CONFIRMED',$1,$1)`, [now],
    );
    await client.query(
      `INSERT INTO owner_assignment_requests
         (id,application_id,passport_document_id,passport_revision,token_hmac,state,created_at,expires_at)
       VALUES ($1,'app-1','doc-passport',1,$2,'PENDING',$3,$3)`, [requestId, token, now],
    );
    await client.query(
      `INSERT INTO outbox
         (id,idempotency_key,contact_id,application_id,message_kind,recipient_role,
          cipher_minimal_payload,state,created_at,updated_at)
       VALUES ('o1','i1',$1,'app-1','STATUS','STUDENT',$2,'QUEUED',$3,$3)`,
      [adminId, encryptField('queued student reply', key, 1), now],
    );
  });
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await seed(); });

describe('administrator owner assignment', () => {
  it('accepts one authorized, case-bound decision and suppresses queued student messages', async () => {
    const result = await handleAdminMessage(pool, ctx, {
      fromWa: 'wa-admin', text: `APPROVE ${requestId} ${token} Mukter`, now,
    });
    expect(result).toEqual({ accepted: true, reason: 'OK' });
    const app = await pool.query<{ status: string; owner_id: string }>(
      "SELECT status, owner_id FROM applications WHERE id='app-1'",
    );
    expect(app.rows[0]).toEqual({ status: 'PASSPORT_SYNCING', owner_id: 'owner:mukter' });
    const outbox = await pool.query<{ state: string }>("SELECT state FROM outbox WHERE id='o1'");
    expect(outbox.rows[0]?.state).toBe('CANCELLED');
  });

  it('rejects unauthorized, stale and replayed approvals without changing state', async () => {
    expect((await handleAdminMessage(pool, ctx, {
      fromWa: 'wa-other', text: `APPROVE ${requestId} ${token} Mukter`, now,
    })).reason).toBe('UNAUTHORIZED');

    expect((await handleAdminMessage(pool, ctx, {
      fromWa: 'wa-admin', text: `APPROVE ${requestId} wrong-token Mukter`, now,
    })).reason).toBe('STALE_OR_WRONG_CASE');

    expect((await handleAdminMessage(pool, ctx, {
      fromWa: 'wa-admin', text: `APPROVE wrong-case ${token} Mukter`, now,
    })).reason).toBe('NOT_PENDING');

    const app = await pool.query<{ status: string }>("SELECT status FROM applications WHERE id='app-1'");
    expect(app.rows[0]?.status).toBe('AWAITING_OWNER_APPROVAL');

    expect((await handleAdminMessage(pool, ctx, {
      fromWa: 'wa-admin', text: `APPROVE ${requestId} ${token} Mukter`, now,
    })).accepted).toBe(true);
    expect((await handleAdminMessage(pool, ctx, {
      fromWa: 'wa-admin', text: `APPROVE ${requestId} ${token} Own`, now,
    })).reason).toBe('NOT_PENDING');
  });
});
