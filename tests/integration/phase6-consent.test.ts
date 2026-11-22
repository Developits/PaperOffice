import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';
import type { NormalizedMessage } from '../../src/conversation/webhook.js';
import {
  hasValidSensitiveMediaConsent, privacyAcknowledged, sensitiveIntakeAllowed,
  PRIVACY_NOTICE_VERSION,
} from '../../src/conversation/consent.js';

let pool: Pool;
const key = randomBytes(32);
const now = '2026-11-19T00:00:00.000Z';
const ctx = { waHmacKey: key, fieldKey: key, keyVersion: 1, tokenKey: key, now };

function message(id: string, body: string): NormalizedMessage {
  return {
    kind: 'message', messageId: id, from: 'wa-consent',
    timestamp: now, type: 'text', text: body,
  };
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await resetDomainData(pool); });

describe('versioned consent capture', () => {
  it('records notice acknowledgement, explicit consent and revocation', async () => {
    const first = await handleInboundMessage(pool, ctx, message('c1', 'START'));
    expect(first.applicationId).not.toBeNull();
    const applicationId = first.applicationId!;

    await handleInboundMessage(pool, ctx, message('c2', 'PRIVACY_ACK'));
    const app = await pool.query<{ privacy_ack_at: Date | null; privacy_notice_version: string | null }>(
      'SELECT privacy_ack_at, privacy_notice_version FROM applications WHERE id=$1', [applicationId],
    );
    expect(app.rows[0]?.privacy_notice_version).toBe(PRIVACY_NOTICE_VERSION);
    expect(app.rows[0]?.privacy_ack_at).toBeInstanceOf(Date);
    expect(await privacyAcknowledged(pool, applicationId)).toBe(true);

    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId, contactId: first.contactId,
    })).toBe(false);

    const granted = await handleInboundMessage(pool, ctx, message('c3', 'CONSENT_SENSITIVE'));
    expect(granted.kind).toBe('CONSENT_GRANTED');
    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId, contactId: first.contactId,
    })).toBe(true);

    // Consent alone does not enable collection: the provider gate is still closed.
    expect(sensitiveIntakeAllowed({
      featureEnabled: false, consentValid: true, privacyAcked: true,
    })).toBe(false);

    const stopped = await handleInboundMessage(pool, ctx, message('c4', 'STOP'));
    expect(stopped.kind).toBe('STOP');
    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId, contactId: first.contactId,
    })).toBe(false);
    const withdrawn = await pool.query<{ state: string }>(
      'SELECT state FROM consent_records WHERE application_id=$1', [applicationId],
    );
    expect(withdrawn.rows[0]?.state).toBe('WITHDRAWN');
  });

  it('does not grant sensitive-media consent before the notice is acknowledged', async () => {
    const first = await handleInboundMessage(pool, ctx, message('c5', 'START'));
    const result = await handleInboundMessage(pool, ctx, message('c6', 'CONSENT_SENSITIVE'));
    expect(result.kind).toBe('IGNORED');
    expect(await hasValidSensitiveMediaConsent(pool, {
      applicationId: first.applicationId!, contactId: first.contactId,
    })).toBe(false);
  });
});
