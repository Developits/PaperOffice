import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { withTransaction } from '../../src/repositories/db.js';
import { findOrCreateContact } from '../../src/repositories/contacts.js';
import { encryptField } from '../../src/security/encryption.js';
import { applyProviderStatus, dispatchOutbox } from '../../src/jobs/outbox.js';
import { RecordingWhatsappGateway } from '../../src/adapters/whatsapp.js';

let pool: Pool;
const key = randomBytes(32);
const now = new Date('2026-11-18T00:00:00.000Z');

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });

async function setup(status: string, lastInbound: string, messageKind: string): Promise<{ contactId: string; gateway: RecordingWhatsappGateway }> {
  await resetDomainData(pool);
  const contactId = await withTransaction(pool, (c) => findOrCreateContact(c, {
    waAddress: 'wa-outbox', waHmacKey: key, fieldKey: key, keyVersion: 1, now: now.toISOString(),
  }));
  await pool.query(
    `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
     VALUES ('app-1',$1,'en',$2,$2,$2)`, [status, now.toISOString()],
  );
  await pool.query('UPDATE contacts SET last_inbound_at=$2 WHERE id=$1', [contactId, lastInbound]);
  await pool.query(
    `INSERT INTO outbox
       (id,idempotency_key,contact_id,application_id,message_kind,recipient_role,
        cipher_minimal_payload,state,created_at,updated_at)
     VALUES ('o1','idem-1',$1,'app-1',$2,'STUDENT',$3,'QUEUED',$4,$4)`,
    [contactId, messageKind, encryptField('synthetic message', key, 1), now.toISOString()],
  );
  return { contactId, gateway: new RecordingWhatsappGateway() };
}

function dispatchConfig(gateway: RecordingWhatsappGateway, approved: string[] = []) {
  return { fieldKey: key, approvedTemplates: approved, serviceWindowHours: 24, now };
}

describe('outbox dispatch', () => {
  it('sends queued messages and records the provider receipt', async () => {
    const { gateway } = await setup('COLLECTING', now.toISOString(), 'STATUS');
    const result = await dispatchOutbox(pool, gateway, dispatchConfig(gateway, ['STATUS']));
    expect(result).toMatchObject({ sent: 1, unknown: 0 });
    expect(gateway.sent).toHaveLength(1);
    const row = await pool.query<{ state: string }>("SELECT state FROM outbox WHERE id='o1'");
    expect(row.rows[0]?.state).toBe('SENT');
  });

  it('cancels previously queued student items at dispatch while gated', async () => {
    const { gateway } = await setup('AWAITING_OWNER_APPROVAL', now.toISOString(), 'STATUS');
    const result = await dispatchOutbox(pool, gateway, dispatchConfig(gateway, ['STATUS']));
    expect(result.cancelled).toBe(1);
    expect(gateway.sent).toHaveLength(0);
  });

  it('treats an ambiguous provider response as UNKNOWN and never resends it', async () => {
    const { gateway } = await setup('COLLECTING', now.toISOString(), 'STATUS');
    gateway.outcome = 'UNKNOWN';
    expect((await dispatchOutbox(pool, gateway, dispatchConfig(gateway, ['STATUS']))).unknown).toBe(1);
    expect((await dispatchOutbox(pool, gateway, dispatchConfig(gateway, ['STATUS']))).sent).toBe(0);
    expect(gateway.sent).toHaveLength(1);

    const providerId = `wa-mock:1:STATUS`;
    expect(await applyProviderStatus(pool, providerId, 'delivered')).toBe(true);
    const row = await pool.query<{ state: string }>("SELECT state FROM outbox WHERE id='o1'");
    expect(row.rows[0]?.state).toBe('SENT');
  });

  it('suppresses unapproved templates outside the service window without deleting state', async () => {
    const old = new Date(now.getTime() - 48 * 3_600_000).toISOString();
    const { gateway } = await setup('COLLECTING', old, 'OWNER_ASSIGNMENT');
    const result = await dispatchOutbox(pool, gateway, dispatchConfig(gateway, ['STATUS']));
    expect(result.suppressed).toBe(1);
    expect(gateway.sent).toHaveLength(0);
    const row = await pool.query<{ state: string }>("SELECT state FROM outbox WHERE id='o1'");
    expect(row.rows[0]?.state).toBe('QUEUED');
  });
});
