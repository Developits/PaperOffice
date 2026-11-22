import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migratedPool, resetDomainData } from './helpers.js';
import { runReminderSweep } from '../../src/jobs/reminders.js';

let pool: Pool;
const key = randomBytes(32);
const now = new Date('2026-11-20T00:00:00.000Z');
const old = new Date(now.getTime() - 73 * 3_600_000).toISOString();

async function setup(status = 'COLLECTING', optIn = 1, activity = old): Promise<void> {
  await resetDomainData(pool);
  await pool.query(
    `INSERT INTO contacts (id,wa_lookup_hmac,cipher_wa_address,created_at,updated_at)
     VALUES ('c1','h1','x',$1,$1)`, [old],
  );
  await pool.query(
    `INSERT INTO applications (id,status,locale,last_activity_at,created_at,updated_at)
     VALUES ('app-1',$1,'bn',$2,$2,$2)`, [status, activity],
  );
  await pool.query(
    `INSERT INTO contact_applications
       (contact_id,application_id,authorization_state,reminder_opt_in,reminder_opt_in_at)
     VALUES ('c1','app-1','AUTHORIZED',$1,$2)`, [optIn, old],
  );
}

beforeAll(async () => { pool = await migratedPool(); });
afterAll(async () => { await pool.end(); });
beforeEach(async () => { await setup(); });

describe('72-hour opt-in reminders', () => {
  it('schedules one deduplicated slot with generic approved content', async () => {
    const config = {
      fieldKey: key, now, intervalHours: 72, approvedTemplates: ['REMINDER'],
    };
    expect(await runReminderSweep(pool, config)).toBe(1);
    expect(await runReminderSweep(pool, config)).toBe(0);
    const outbox = await pool.query<{ message_kind: string }>(
      "SELECT message_kind FROM outbox WHERE message_kind='REMINDER'",
    );
    expect(outbox.rows).toHaveLength(1);
    const slot = await pool.query<{ last_reminder_slot: string }>(
      "SELECT last_reminder_slot FROM contact_applications WHERE application_id='app-1'",
    );
    expect(slot.rows[0]?.last_reminder_slot).toBeTruthy();
  });

  it('suppresses reminders after STOP, while gated, too recently active, or without approval', async () => {
    await setup('COLLECTING', 0);
    expect(await runReminderSweep(pool, {
      fieldKey: key, now, intervalHours: 72, approvedTemplates: ['REMINDER'],
    })).toBe(0);

    await setup('AWAITING_OWNER_APPROVAL');
    expect(await runReminderSweep(pool, {
      fieldKey: key, now, intervalHours: 72, approvedTemplates: ['REMINDER'],
    })).toBe(0);

    await setup('COLLECTING', 1, now.toISOString());
    expect(await runReminderSweep(pool, {
      fieldKey: key, now, intervalHours: 72, approvedTemplates: ['REMINDER'],
    })).toBe(0);

    await setup('COLLECTING');
    expect(await runReminderSweep(pool, {
      fieldKey: key, now, intervalHours: 72, approvedTemplates: [],
    })).toBe(0);
  });
});
