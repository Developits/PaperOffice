import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { withTransaction } from '../../src/repositories/db.js';
import {
  findOrCreateContact, isAuthorizedForApplication, recordInboundActivity,
  selectedApplication, setReminderOptIn,
} from '../../src/repositories/contacts.js';
import { acceptInbound, inboxState } from '../../src/repositories/inbox.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });

describe('durable inbound receipt', () => {
  it('resolves a contact by keyed HMAC, never by raw number', async () => {
    const first = await withTransaction(pool, (c) => findOrCreateContact(c, {
      waAddress: 'wa-1', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
    }));
    const second = await withTransaction(pool, (c) => findOrCreateContact(c, {
      waAddress: 'wa-1', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
    }));
    expect(second).toBe(first);
    const stored = await pool.query<{ wa_lookup_hmac: string; cipher_wa_address: string }>(
      'SELECT wa_lookup_hmac, cipher_wa_address FROM contacts WHERE id=$1', [first],
    );
    expect(stored.rows[0]?.wa_lookup_hmac).not.toContain('wa-1');
    expect(stored.rows[0]?.cipher_wa_address).not.toContain('wa-1');
  });

  it('deduplicates each provider message and commits inbox plus job atomically', async () => {
    const contactId = await withTransaction(pool, (c) => findOrCreateContact(c, {
      waAddress: 'wa-2', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
    }));
    const input = {
      messageId: 'wamid.1', contactId, applicationId: null, kind: 'text',
      summary: 'START', fieldKey: key, keyVersion: 1, now,
      jobId: 'job-1', jobKind: 'ingest',
    };
    expect(await withTransaction(pool, (c) => acceptInbound(c, input))).toBe(true);
    expect(await withTransaction(pool, (c) => acceptInbound(c, {
      ...input, jobId: 'job-2',
    }))).toBe(false);
    expect(await withTransaction(pool, (c) => inboxState(c, 'wamid.1'))).toBe('QUEUED');
    const jobs = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM jobs');
    const inbox = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM inbound_messages');
    expect(jobs.rows[0]?.count).toBe('1');
    expect(inbox.rows[0]?.count).toBe('1');
  });

  it('does not reveal a record to an unauthorized contact and honours STOP', async () => {
    const contactId = await withTransaction(pool, (c) => findOrCreateContact(c, {
      waAddress: 'wa-3', waHmacKey: key, fieldKey: key, keyVersion: 1, now,
    }));
    await pool.query(
      `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
       VALUES ('app-1','COLLECTING','en',$1,$1,$1)`, [now],
    );
    await pool.query(
      `INSERT INTO contact_applications
         (contact_id,application_id,authorization_state,relationship,reminder_opt_in)
       VALUES ($1,'app-1','PENDING','SELF',1)`, [contactId],
    );
    expect(await withTransaction(pool, (c) => isAuthorizedForApplication(c, contactId, 'app-1'))).toBe(false);
    expect(await withTransaction(pool, (c) => selectedApplication(c, contactId))).toBeNull();

    await withTransaction(pool, (c) => setReminderOptIn(c, contactId, 'app-1', false, now));
    await withTransaction(pool, (c) => recordInboundActivity(c, contactId, 'app-1', now));
    const row = await pool.query<{ reminder_opt_in: number; last_activity_at: Date }>(
      `SELECT ca.reminder_opt_in, a.last_activity_at FROM contact_applications ca
       JOIN applications a ON a.id=ca.application_id
       WHERE ca.contact_id=$1 AND ca.application_id='app-1'`, [contactId],
    );
    expect(row.rows[0]?.reminder_opt_in).toBe(0);
    expect(row.rows[0]?.last_activity_at).toBeInstanceOf(Date);
  });
});
