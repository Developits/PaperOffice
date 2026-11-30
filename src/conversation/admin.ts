import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { findOrCreateContact } from '../repositories/contacts.js';
import { approveAssignment, enqueueOutboxMessage } from '../repositories/records.js';
import { enqueueJob } from '../repositories/ledger.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import { hmacToken } from '../security/hmac.js';
import { ownerForCode } from '../domain/owners.js';
import type { Locale } from '../domain/enums.js';
import { t, askCountryMessage } from './i18n.js';

export interface AdminApprovalCommand {
  readonly kind: 'APPROVE';
  readonly caseId: string;
  readonly token: string;
  readonly ownerCode: 'Mukter' | 'Own';
}

export interface AdminContext {
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly adminAllowlist: readonly string[];
  readonly tokenKey: Buffer;
}

export interface AdminResult {
  readonly accepted: boolean;
  readonly reason: 'OK' | 'BAD_COMMAND' | 'UNAUTHORIZED' | 'STALE_OR_WRONG_CASE' | 'INVALID_OWNER' | 'NOT_PENDING';
}

export function parseAdminCommand(text: string): AdminApprovalCommand | null {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 4 || parts[0] !== 'APPROVE') return null;
  const owner = ownerForCode(parts[3] ?? '');
  if (owner === null) return null;
  return { kind: 'APPROVE', caseId: parts[1]!, token: parts[2]!, ownerCode: owner };
}

function safeEqualText(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function audit(
  client: PoolClient,
  applicationId: string | null,
  actorId: string | null,
  reason: AdminResult['reason'],
  now: string,
): Promise<unknown> {
  return client.query(
    `INSERT INTO audit_events (id, application_id, actor_kind, actor_id, action, result_code, event_at)
     VALUES ($1,$2,'ADMIN',$3,'OWNER_DECISION',$4,$5)`,
    [`audit:admin:${randomUUID()}`, applicationId, actorId, reason, now],
  );
}

export async function handleAdminMessage(
  pool: Pool,
  ctx: AdminContext,
  input: { readonly fromWa: string; readonly text: string; readonly now: string },
): Promise<AdminResult> {
  const command = parseAdminCommand(input.text);
  if (!command) return { accepted: false, reason: 'BAD_COMMAND' };
  if (!ctx.adminAllowlist.includes(input.fromWa)) return { accepted: false, reason: 'UNAUTHORIZED' };

  return withTransaction(pool, async (client) => {
    const contactId = await findOrCreateContact(client, {
      waAddress: input.fromWa, waHmacKey: ctx.waHmacKey, fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion, now: input.now,
    });
    const principal = await client.query<{ role: string }>(
      `SELECT role FROM admin_principals WHERE contact_id=$1 AND active=1`, [contactId],
    );
    if (principal.rows[0]?.role !== 'ADMIN') {
      await audit(client, null, contactId, 'UNAUTHORIZED', input.now);
      return { accepted: false, reason: 'UNAUTHORIZED' };
    }

    const request = await client.query<{
      application_id: string; state: string; passport_document_id: string; passport_revision: number;
    }>(
      `SELECT application_id, state, passport_document_id, passport_revision
       FROM owner_assignment_requests WHERE id=$1`,
      [command.caseId],
    );
    const found = request.rows[0];
    if (!found || found.state !== 'PENDING') {
      await audit(client, found?.application_id ?? null, contactId, 'STALE_OR_WRONG_CASE', input.now);
      return { accepted: false, reason: 'NOT_PENDING' };
    }

    const expected = hmacToken(ctx.tokenKey, `${command.caseId}:${found.passport_revision}`);
    if (!safeEqualText(expected, command.token)) {
      await audit(client, found.application_id, contactId, 'STALE_OR_WRONG_CASE', input.now);
      return { accepted: false, reason: 'STALE_OR_WRONG_CASE' };
    }

    const app = await client.query<{ revision: number; locale: Locale }>(
      'SELECT revision, locale FROM applications WHERE id=$1 FOR UPDATE', [found.application_id],
    );
    const revision = app.rows[0]?.revision;
    if (revision === undefined) {
      await audit(client, found.application_id, contactId, 'STALE_OR_WRONG_CASE', input.now);
      return { accepted: false, reason: 'STALE_OR_WRONG_CASE' };
    }

    const ownerId = command.ownerCode === 'Mukter' ? 'owner:mukter' : 'owner:own';
    const accepted = await approveAssignment(client, {
      requestId: command.caseId,
      token: command.token,
      adminContactId: contactId,
      ownerId,
      expectedRevision: revision,
      now: input.now,
    });
    await audit(client, found.application_id, contactId, accepted ? 'OK' : 'STALE_OR_WRONG_CASE', input.now);
    if (!accepted) return { accepted: false, reason: 'STALE_OR_WRONG_CASE' };

    // If the staged passport expired during admin wait, enter PASSPORT_RECOVERY
    // instead of attempting sync from expired bytes.
    const passportDoc = await queryOne<{ state: string }>(
      client, 'SELECT state FROM documents WHERE id=$1', [found.passport_document_id],
    );
    if (passportDoc?.state === 'EXPIRED') {
      await client.query(
        `UPDATE applications SET status='PASSPORT_RECOVERY', revision=revision+1, updated_at=$2
         WHERE id=$1`,
        [found.application_id, input.now],
      );
      const studentContact = await queryOne<{ contact_id: string }>(
        client,
        `SELECT contact_id FROM contact_applications
         WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
        [found.application_id],
      );
      if (studentContact !== null) {
        const locale = app.rows[0]?.locale ?? 'en';
        await enqueueOutboxMessage(client, {
          id: `outbox:recovery:${found.application_id}:${command.caseId}`,
          idempotencyKey: `recovery:${command.caseId}`,
          contactId: studentContact.contact_id,
          applicationId: found.application_id,
          messageKind: 'PASSPORT_RECOVERY_REQUEST',
          payload: t(
            locale,
            'Your owner assignment is approved, but your previous passport upload expired. Please send a fresh photo/PDF of your passport bio page.',
            'আপনার অনুমোদন সম্পন্ন হয়েছে, তবে আগের পাসপোর্ট ফাইলটির মেয়াদ শেষ হয়ে গেছে। অনুগ্রহ করে আবার পাসপোর্টের বায়ো পেজ পাঠান।',
          ),
          fieldKey: ctx.fieldKey,
          keyVersion: ctx.keyVersion,
          now: input.now,
        });
      }
      return { accepted: true, reason: 'OK' };
    }

    const route = await queryOne<{ onboarding_version: number; degree: string | null; current_country: string | null }>(client,
      'SELECT onboarding_version,degree,current_country FROM applications WHERE id=$1', [found.application_id]);
    if (route?.onboarding_version === 2 && (!route.degree || !route.current_country)) {
      await client.query(`UPDATE applications SET status='ONBOARDING',onboarding_step='RESIDENCE',revision=revision+1,updated_at=$2 WHERE id=$1`, [found.application_id, input.now]);
      const student = await queryOne<{ contact_id: string }>(client, `SELECT contact_id FROM contact_applications WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`, [found.application_id]);
      if (student) await enqueueOutboxMessage(client, {
        id: `outbox:route:${command.caseId}`, idempotencyKey: `route:${command.caseId}`,
        contactId: student.contact_id, applicationId: found.application_id, messageKind: 'ONBOARDING_COUNTRY',
        payload: askCountryMessage(app.rows[0]?.locale), fieldKey: ctx.fieldKey, keyVersion: ctx.keyVersion, now: input.now,
      });
      return { accepted: true, reason: 'OK' };
    }

    // Queue passport sync automatically when a confirmed confirmation exists.
    const confirmation = await queryOne<{ id: string; document_revision: number | null }>(
      client,
      `SELECT id, document_revision FROM confirmations
       WHERE application_id=$1 AND document_id=$2 AND status='CONFIRMED'
       ORDER BY resolved_at DESC NULLS LAST, created_at DESC LIMIT 1`,
      [found.application_id, found.passport_document_id],
    );
    if (confirmation !== null) {
      const syncJobId = `sync:${confirmation.id}`;
      await client.query(
        `INSERT INTO sync_jobs
           (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint,
            created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'QUEUED','CONFIRMED',$6,$6)
         ON CONFLICT (confirmation_id) DO NOTHING`,
        [syncJobId, found.application_id, found.passport_document_id, confirmation.id,
          confirmation.document_revision ?? found.passport_revision, input.now],
      );
      await enqueueJob(client, {
        id: `job:${syncJobId}`,
        idempotencyKey: `sync:${syncJobId}`,
        applicationId: found.application_id,
        documentId: found.passport_document_id,
        kind: 'sync',
      });
    }

    return { accepted: true, reason: 'OK' };
  });
}
