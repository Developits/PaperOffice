import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import type { NormalizedMessage } from '../../src/conversation/webhook.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-18T00:00:00.000Z';
const ctx = { waHmacKey: key, fieldKey: key, keyVersion: 1, tokenKey: key, now };

function message(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    kind: 'message', messageId: `m-${Math.random()}`, from: 'wa-student',
    timestamp: now, type: 'text', text: 'START', ...overrides,
  };
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });

describe('inbound message handling', () => {
  it('asks consent then the passport number before any country degree or visa question, and rejects WhatsApp files', async () => {
    const first = await handleInboundMessage(pool, ctx, message());
    await handleInboundMessage(pool, ctx, message({ text: 'PRIVACY_ACK' }));
    const app = await pool.query('SELECT onboarding_step,degree,current_country,visa_type FROM applications WHERE id=$1', [first.applicationId]);
    expect(app.rows[0]).toEqual({ onboarding_step: 'CONSENT_SENSITIVE', degree: null, current_country: null, visa_type: null });
    await handleInboundMessage(pool, ctx, message({ text: 'CONSENT_SENSITIVE' }));
    const after = await pool.query('SELECT degree,current_country,visa_type FROM applications WHERE id=$1', [first.applicationId]);
    expect(after.rows[0]).toEqual({ degree: null, current_country: null, visa_type: null });
    const media = await handleInboundMessage(pool, ctx, message({ type: 'image', mediaId: 'passport' }));
    expect(media.kind).toBe('POLICY_BLOCKED');
    expect((await pool.query('SELECT id FROM documents WHERE application_id=$1', [first.applicationId])).rowCount).toBe(0);
  });
  it('gives a privacy notice to a new contact without revealing any record', async () => {
    const event = message({ messageId: 'm1' });
    const result = await handleInboundMessage(pool, ctx, event);
    expect(result.kind).toBe('PRIVACY_NOTICE');
    expect(result.applicationId).toContain('app:');
    const outbox = await pool.query<{ message_kind: string; recipient_role: string }>(
      `SELECT message_kind, recipient_role FROM outbox WHERE application_id=$1`, [result.applicationId],
    );
    expect(outbox.rows[0]).toEqual({ message_kind: 'PRIVACY_NOTICE', recipient_role: 'STUDENT' });
    const apps = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM applications');
    expect(apps.rows[0]?.count).toBe('1');
  });

  it('honours STOP silently and deduplicates provider message IDs', async () => {
    await handleInboundMessage(pool, ctx, message({ messageId: 'm2' }));
    const stopped = await handleInboundMessage(pool, ctx, message({ messageId: 'm3', text: 'STOP' }));
    expect(stopped.kind).toBe('STOP');
    const optIn = await pool.query<{ reminder_opt_in: number }>(
      'SELECT reminder_opt_in FROM contact_applications WHERE contact_id=$1', [stopped.contactId],
    );
    expect(optIn.rows[0]?.reminder_opt_in).toBe(0);

    const duplicate = await handleInboundMessage(pool, ctx, message({ messageId: 'm3', text: 'STOP' }));
    expect(duplicate.kind).toBe('DUPLICATE');
    const inbox = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM inbound_messages');
    expect(inbox.rows[0]?.count).toBe('2');
  });

  it('rejects WhatsApp media while gated without staging it or replying', async () => {
    const first = await handleInboundMessage(pool, ctx, message({ messageId: 'm4' }));
    await handleInboundMessage(pool, ctx, message({ messageId: 'm4-privacy', text: 'PRIVACY_ACK' }));
    await handleInboundMessage(pool, ctx, message({ messageId: 'm4-consent', text: 'CONSENT_SENSITIVE' }));
    await pool.query(
      `UPDATE applications SET status='AWAITING_OWNER_APPROVAL' WHERE id=$1`, [first.applicationId],
    );
    const mediaEvent: NormalizedMessage = {
      kind: 'message', messageId: 'm5', from: 'wa-student', timestamp: now,
      type: 'image', mediaId: 'media-5',
    };
    const staged = await handleInboundMessage(pool, ctx, mediaEvent);
    expect(staged.kind).toBe('POLICY_BLOCKED');
    expect((await pool.query("SELECT id FROM jobs WHERE kind IN ('ingest','extract')")).rowCount).toBe(0);
    expect((await pool.query('SELECT id FROM documents')).rowCount).toBe(0);
    const outbox = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM outbox WHERE id='outbox:m5'`,
    );
    expect(outbox.rows[0]?.count).toBe('0');
  });
});
