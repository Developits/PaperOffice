import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import { ensureDefaultOwners } from '../../src/repositories/records.js';
import { decryptField } from '../../src/security/encryption.js';
import { hmacToken } from '../../src/security/hmac.js';

let pool: Pool;
const key = randomBytes(32);
const t0 = '2026-12-02T10:00:00.000Z';

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });

function ctx(now = t0) {
  return {
    waHmacKey: key,
    passportHmacKey: key,
    fieldKey: key,
    keyVersion: 1,
    tokenKey: key,
    adminAllowlist: ['8801700009999'],
    portalBaseUrl: 'https://upload.example.com',
    uploadTokenTtlDays: 30,
    now,
  };
}

describe('v4.0 Q&A-first onboarding, new/old/new-phone detection & WhatsApp media rejection', () => {
  it('runs Q&A-first onboarding, admin 1-tap approval, returning same-phone & new-phone linking, and rejects WA media', async () => {
    await resetDomainData(pool);
    await ensureDefaultOwners(pool, { mukter: 'drive-mukter', own: 'drive-own' });

    const phone1 = '8801711111111';
    let seq = 1;
    const sendText = (from: string, text: string) => handleInboundMessage(pool, ctx(), {
      kind: 'message', messageId: `m:${seq++}`, from, timestamp: t0, type: 'text', text,
    });

    await sendText(phone1, 'START');
    await sendText(phone1, 'PRIVACY_ACK');
    await sendText(phone1, 'CONSENT_SENSITIVE');
    await sendText(phone1, 'A12345678');
    await sendText(phone1, 'Rahim Uddin');
    await sendText(phone1, 'Bangladesh');
    await sendText(phone1, 'Bangladesh');
    await sendText(phone1, 'BACHELOR');
    await sendText(phone1, 'rahim@example.com');
    await sendText(phone1, '+8801711111111');
    await sendText(phone1, 'Dhaka, Bangladesh');
    await sendText(phone1, 'Computer Science');
    await sendText(phone1, 'Politecnico di Milano');
    await sendText(phone1, 'Milan');

    const appRow = (await pool.query<{ id: string; status: string; locale: string }>(
      `SELECT id, status, locale FROM applications LIMIT 1`,
    )).rows[0]!;
    expect(appRow.status).toBe('AWAITING_OWNER_APPROVAL');
    expect(appRow.locale).toBe('bn');

    const reqRow = (await pool.query<{ id: string; passport_document_id: string | null }>(
      `SELECT id, passport_document_id FROM owner_assignment_requests WHERE application_id=$1`,
      [appRow.id],
    )).rows[0]!;
    expect(reqRow.passport_document_id).toBeNull();

    // Admin 1-tap approval
    const approvalToken = hmacToken(key, `${reqRow.id}:1`);
    const adminRes = await sendText('8801700009999', `APPROVE ${reqRow.id} ${approvalToken} Own`);
    expect(adminRes.accepted).toBe(true);

    const afterApprove = (await pool.query<{ status: string; owner_id: string }>(
      `SELECT status, owner_id FROM applications WHERE id=$1`,
      [appRow.id],
    )).rows[0]!;
    expect(afterApprove.status).toBe('COLLECTING');
    expect(afterApprove.owner_id).toBe('owner:own');

    const portalOutbox = (await pool.query<{ cipher_minimal_payload: string }>(
      `SELECT cipher_minimal_payload FROM outbox WHERE application_id=$1 AND message_kind='PORTAL_LINK' ORDER BY created_at DESC LIMIT 1`,
      [appRow.id],
    )).rows[0]!;
    expect(decryptField(portalOutbox.cipher_minimal_payload, key)).toContain('https://upload.example.com/u/');

    // WhatsApp media is never staged; directs to portal link.
    const mediaRes = await handleInboundMessage(pool, ctx(), {
      kind: 'message', messageId: `m:${seq++}`, from: phone1, timestamp: t0, type: 'image', mediaId: 'wa-media-1',
    });
    expect(mediaRes.kind).toBe('POLICY_BLOCKED');
    const docsCount = (await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM documents`)).rows[0]!.cnt;
    expect(Number(docsCount)).toBe(0);

    // Different phone entering same passport number holds silently for admin phone-link approval.
    const phone2 = '8801822222222';
    await sendText(phone2, 'START');
    await sendText(phone2, 'PRIVACY_ACK');
    await sendText(phone2, 'CONSENT_SENSITIVE');
    await sendText(phone2, 'A12345678');

    const linkReq = (await pool.query<{ id: string; token_hmac: string; state: string }>(
      `SELECT id, token_hmac, state FROM phone_link_requests LIMIT 1`,
    )).rows[0]!;
    expect(linkReq.state).toBe('PENDING');

    const linkApprove = await sendText('8801700009999', `LINK_PHONE ${linkReq.id} ${linkReq.token_hmac.slice(0, 12)} APPROVE`);
    expect(linkApprove.accepted).toBe(true);

    const linkAfter = (await pool.query<{ state: string }>(`SELECT state FROM phone_link_requests WHERE id=$1`, [linkReq.id])).rows[0]!;
    expect(linkAfter.state).toBe('APPROVED');
  });
});
