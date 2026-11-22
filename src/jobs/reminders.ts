import type { Pool } from 'pg';
import { enqueueOutboxMessage } from '../repositories/records.js';
import { withTransaction } from '../repositories/db.js';

export interface ReminderConfig {
  readonly fieldKey: Buffer;
  readonly now: Date;
  readonly intervalHours: number;
  readonly approvedTemplates: readonly string[];
}

const GENERIC_TEMPLATES: Readonly<Record<string, string>> = {
  en: 'You have documents remaining. Reply STATUS for your current checklist.',
  bn: 'আপনার কিছু নথি বাকি আছে। বর্তমান তালিকার জন্য STATUS লিখুন।',
};

// No automatic opt-in. A reminder is only enqueued after all policy checks pass,
// and the gate is rechecked again by the outbox dispatcher at send time.
export async function runReminderSweep(pool: Pool, config: ReminderConfig): Promise<number> {
  if (!config.approvedTemplates.includes('REMINDER')) return 0;
  const slot = String(Math.floor(config.now.getTime() / (config.intervalHours * 3_600_000)));
  const cutoff = new Date(config.now.getTime() - config.intervalHours * 3_600_000);

  const due = await pool.query<{
    application_id: string; contact_id: string; locale: string; last_reminder_slot: string | null;
  }>(
    `SELECT ca.application_id, ca.contact_id, a.locale, ca.last_reminder_slot
     FROM contact_applications ca
     JOIN applications a ON a.id=ca.application_id
     WHERE ca.authorization_state='AUTHORIZED' AND ca.reminder_opt_in=1
       AND a.status='COLLECTING' AND a.paused=0
       AND a.last_activity_at <= $1
       AND (ca.last_reminder_at IS NULL OR ca.last_reminder_at <= $1)
       AND (ca.last_reminder_slot IS NULL OR ca.last_reminder_slot <> $2)
     ORDER BY ca.application_id`,
    [cutoff, slot],
  );

  let scheduled = 0;
  for (const row of due.rows) {
    const template = GENERIC_TEMPLATES[row.locale] ?? GENERIC_TEMPLATES['en']!;
    const created = await withTransaction(pool, async (client) => {
      const enqueued = await enqueueOutboxMessage(client, {
        id: `outbox:reminder:${row.application_id}:${slot}`,
        idempotencyKey: `reminder:${row.application_id}:${slot}`,
        contactId: row.contact_id,
        applicationId: row.application_id,
        messageKind: 'REMINDER',
        payload: template,
        fieldKey: config.fieldKey,
        keyVersion: 1,
        now: config.now.toISOString(),
      });
      if (!enqueued) return false;
      const updated = await client.query(
        `UPDATE contact_applications SET last_reminder_at=$3, last_reminder_slot=$4
         WHERE contact_id=$1 AND application_id=$2 AND reminder_opt_in=1
           AND (last_reminder_slot IS NULL OR last_reminder_slot <> $4)`,
        [row.contact_id, row.application_id, config.now, slot],
      );
      return (updated.rowCount ?? 0) > 0;
    });
    if (created) scheduled += 1;
  }
  return scheduled;
}
