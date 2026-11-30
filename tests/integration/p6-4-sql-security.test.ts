import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { handleInboundMessage } from '../../src/conversation/messages.js';

let pool: Pool;

beforeAll(async () => {
  pool = await migratedPool();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDomainData(pool);
});

describe('P6.4 SQL injection resistance across real PostgreSQL inbound paths', () => {
  it('treats SQL injection payloads in sender IDs, message text and tokens strictly as bound data', async () => {
    const waHmacKey = randomBytes(32);
    const fieldKey = randomBytes(32);
    const baseCtx = {
      waHmacKey,
      passportHmacKey: waHmacKey,
      fieldKey,
      keyVersion: 1,
      tokenKey: fieldKey,
      adminAllowlist: [],
      sensitiveMediaEnabled: true,
      reviewDeferSeconds: 600,
      tempRetentionDays: 7,
      now: '2026-11-30T10:00:00.000Z',
    };

    const sqliPayloads = [
      "'; DROP TABLE applications; --",
      "CONFIRM ' OR '1'='1",
      "EDIT '; DELETE FROM contacts; --",
      "APPROVE ' UNION SELECT id FROM owners --",
      "TYPE '; TRUNCATE TABLE jobs CASCADE; --",
    ];

    for (let i = 0; i < sqliPayloads.length; i += 1) {
      const res = await handleInboundMessage(pool, baseCtx, {
        kind: 'message',
        messageId: `sqli-msg-${i}'; DROP TABLE inbound_messages; --`,
        from: `88017000000${i}'; DROP TABLE contacts; --`,
        type: 'text',
        text: sqliPayloads[i]!,
        timestamp: '2026-11-30T10:00:00.000Z',
      });
      expect(res.accepted).toBe(true);
    }

    // All domain tables remain intact and contain only the parameterized synthetic rows.
    const counts = await pool.query<{ apps: string; contacts: string; inbox: string }>(
      `SELECT
         (SELECT count(*)::text FROM applications) AS apps,
         (SELECT count(*)::text FROM contacts) AS contacts,
         (SELECT count(*)::text FROM inbound_messages) AS inbox`,
    );
    expect(Number(counts.rows[0]?.apps)).toBe(sqliPayloads.length);
    expect(Number(counts.rows[0]?.contacts)).toBe(sqliPayloads.length);
    expect(Number(counts.rows[0]?.inbox)).toBe(sqliPayloads.length);
  });
});
