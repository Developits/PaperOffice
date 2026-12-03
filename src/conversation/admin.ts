import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { findOrCreateContact } from '../repositories/contacts.js';
import { approveAssignment, enqueueOutboxMessage, insertRequirements } from '../repositories/records.js';
import { rotateUploadToken } from '../repositories/portal-tokens.js';
import { enqueueJob } from '../repositories/ledger.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import { hmacToken } from '../security/hmac.js';
import { ownerForCode } from '../domain/owners.js';
import { buildChecklist } from '../domain/checklist.js';
import type { Degree, Locale, VisaType } from '../domain/enums.js';
import { notifyPortalUpdate } from '../runtime/portal-events.js';
import { t, askCountryMessage } from './i18n.js';

export type AdminApprovalCommand =
  | {
    readonly kind: 'APPROVE';
    readonly caseId: string;
    readonly token: string;
    readonly ownerCode: 'Mukter' | 'Own';
  }
  | {
    readonly kind: 'LINK_PHONE';
    readonly requestId: string;
    readonly token: string;
    readonly decision: 'APPROVE' | 'REJECT';
  };

export interface AdminContext {
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly adminAllowlist: readonly string[];
  readonly tokenKey: Buffer;
  readonly portalBaseUrl?: string;
  readonly uploadTokenTtlDays?: number;
}

export interface AdminResult {
  readonly accepted: boolean;
  readonly reason: 'OK' | 'BAD_COMMAND' | 'UNAUTHORIZED' | 'STALE_OR_WRONG_CASE' | 'INVALID_OWNER' | 'NOT_PENDING';
}

export function parseAdminCommand(text: string): AdminApprovalCommand | null {
  const parts = text.trim().split(/\s+/);
  if (parts.length === 4 && parts[0] === 'APPROVE') {
    const owner = ownerForCode(parts[3] ?? '');
    if (owner === null) return null;
    return { kind: 'APPROVE', caseId: parts[1]!, token: parts[2]!, ownerCode: owner };
  }
  if (parts.length === 4 && parts[0] === 'LINK_PHONE') {
    const decision = parts[3]?.toUpperCase();
    if (decision !== 'APPROVE' && decision !== 'REJECT') return null;
    return { kind: 'LINK_PHONE', requestId: parts[1]!, token: parts[2]!, decision };
  }
  return null;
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

  if (command.kind === 'LINK_PHONE') {
    return resolvePhoneLinkRequest(pool, ctx, {
      fromWa: input.fromWa,
      requestId: command.requestId,
      token: command.token,
      decision: command.decision,
      now: input.now,
    });
  }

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

    const route = await queryOne<{
      onboarding_version: number;
      degree: Degree | null;
      current_country: string | null;
      visa_type: VisaType | null;
      parents_permits: 'BOTH' | 'FATHER' | 'MOTHER' | 'NEITHER' | null;
      checklist_revision: number;
    }>(
      client,
      `SELECT onboarding_version, degree, current_country, visa_type, parents_permits, checklist_revision
       FROM applications WHERE id=$1`,
      [found.application_id],
    );

    if (route?.onboarding_version === 3) {
      await activateV3ApplicationAfterApproval(client, {
        applicationId: found.application_id,
        caseId: command.caseId,
        locale: app.rows[0]?.locale ?? 'en',
        degree: route.degree,
        currentCountry: route.current_country ?? '',
        visaType: route.visa_type,
        parentsPermits: route.parents_permits,
        checklistRevision: route.checklist_revision,
        fieldKey: ctx.fieldKey,
        keyVersion: ctx.keyVersion,
        tokenKey: ctx.tokenKey,
        portalBaseUrl: ctx.portalBaseUrl ?? 'http://localhost:5173',
        uploadTokenTtlDays: ctx.uploadTokenTtlDays ?? 30,
        now: input.now,
      });
      return { accepted: true, reason: 'OK' };
    }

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

async function activateV3ApplicationAfterApproval(
  client: PoolClient,
  input: {
    readonly applicationId: string;
    readonly caseId: string;
    readonly locale: Locale;
    readonly degree: Degree | null;
    readonly currentCountry: string;
    readonly visaType: VisaType | null;
    readonly parentsPermits: 'BOTH' | 'FATHER' | 'MOTHER' | 'NEITHER' | null;
    readonly checklistRevision: number;
    readonly fieldKey: Buffer;
    readonly keyVersion: number;
    readonly tokenKey: Buffer;
    readonly portalBaseUrl: string;
    readonly uploadTokenTtlDays: number;
    readonly now: string;
  },
): Promise<void> {
  const built = buildChecklist(
    {
      degree: input.degree,
      visaType: input.visaType,
      currentCountry: input.currentCountry,
      ...(input.parentsPermits ? { parents: input.parentsPermits } : {}),
    },
    input.checklistRevision + 1,
  );
  if (built.status === 'READY') {
    await insertRequirements(client, input.applicationId, built.rules);
    await client.query(
      `UPDATE applications SET status='COLLECTING', checklist_revision=$2, revision=revision+1, updated_at=$3 WHERE id=$1`,
      [input.applicationId, built.revision, input.now],
    );
    if (input.parentsPermits === 'NEITHER') {
      await client.query(
        `UPDATE requirements SET required_parts_json='["STAFF_REVIEW_PENDING"]', exception_reason_code='NEITHER_PARENT_HOLDS_PERMIT', exception_at=$2
         WHERE application_id=$1 AND category='PARENTS_TRC' AND active=1`,
        [input.applicationId, input.now],
      );
    }
    if (input.visaType === 'ITALY_WORK') {
      await client.query(
        `UPDATE requirements SET required_parts_json='["STAFF_DEFINED_PENDING"]'
         WHERE application_id=$1 AND category='SPONSOR_DOCUMENTS' AND active=1`,
        [input.applicationId],
      );
    }
  } else {
    await client.query(
      `UPDATE applications SET status='COLLECTING', revision=revision+1, updated_at=$2 WHERE id=$1`,
      [input.applicationId, input.now],
    );
  }

  const studentContact = await queryOne<{ contact_id: string }>(
    client,
    `SELECT contact_id FROM contact_applications
     WHERE application_id=$1 AND authorization_state='AUTHORIZED' LIMIT 1`,
    [input.applicationId],
  );
  if (studentContact) {
    const initConfId = `init:${input.applicationId}`;
    await client.query(
      `INSERT INTO confirmations
         (id, application_id, document_id, contact_id, token_hmac, status, expires_at, created_at, resolved_at)
       VALUES ($1, $2, NULL, $3, $4, 'CONFIRMED', $5, $5, $5)
       ON CONFLICT (id) DO NOTHING`,
      [initConfId, input.applicationId, studentContact.contact_id, hmacToken(input.tokenKey, initConfId), input.now],
    );
    const syncJobId = `sync:${initConfId}`;
    await client.query(
      `INSERT INTO sync_jobs
         (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
       VALUES ($1, $2, NULL, $3, 1, 'QUEUED', 'UPLOAD_VERIFIED', $4, $4)
       ON CONFLICT (confirmation_id) DO NOTHING`,
      [syncJobId, input.applicationId, initConfId, input.now],
    );
    await enqueueJob(client, {
      id: `job:${syncJobId}`,
      idempotencyKey: `sync:${syncJobId}`,
      applicationId: input.applicationId,
      kind: 'sync',
    });

    const token = await rotateUploadToken(client, {
      applicationId: input.applicationId,
      contactId: studentContact.contact_id,
      tokenKey: input.tokenKey,
      ttlDays: input.uploadTokenTtlDays,
      now: input.now,
    });
    const link = `${input.portalBaseUrl.replace(/\/+$/, '')}/u/${token.rawToken}`;
    const mandatoryCount = built.status === 'READY' ? built.rules.filter((r) => r.mandatory).length : 0;
    const optionalCount = built.status === 'READY' ? built.rules.filter((r) => !r.mandatory).length : 0;

    await enqueueOutboxMessage(client, {
      id: `outbox:portal-ready:${input.caseId}`,
      idempotencyKey: `portal-ready:${input.caseId}`,
      contactId: studentContact.contact_id,
      applicationId: input.applicationId,
      messageKind: 'PORTAL_LINK',
      payload: t(
        input.locale,
        `Your profile is approved! You have ${mandatoryCount} mandatory and ${optionalCount} optional documents to upload.\n\nUpload your files anytime using your personal link:\n${link}`,
        `আপনার প্রোফাইল অনুমোদিত হয়েছে! আপনার ${mandatoryCount}টি বাধ্যতামূলক এবং ${optionalCount}টি ঐচ্ছিক নথি আপলোড করতে হবে।\n\nযেকোনো সময় আপনার ব্যক্তিগত লিংকে নথি আপলোড করুন:\n${link}`,
      ),
      fieldKey: input.fieldKey,
      keyVersion: input.keyVersion,
      now: input.now,
    });
  }
}

export async function approveOwnerAssignmentById(
  pool: Pool,
  ctx: Pick<AdminContext, 'fieldKey' | 'keyVersion' | 'tokenKey' | 'portalBaseUrl' | 'uploadTokenTtlDays'>,
  input: {
    readonly requestId: string;
    readonly ownerCode: 'Mukter' | 'Own';
    readonly adminContactId: string | null;
    readonly now: string;
  },
): Promise<AdminResult> {
  const result = await withTransaction(pool, async (client) => {
    const req = await queryOne<{ application_id: string; state: string; passport_revision: number }>(
      client,
      `SELECT application_id, state, passport_revision FROM owner_assignment_requests WHERE id=$1 FOR UPDATE`,
      [input.requestId],
    );
    if (!req || req.state !== 'PENDING') return { accepted: false, reason: 'NOT_PENDING' as const };
    const app = await queryOne<{
      revision: number; locale: Locale; onboarding_version: number;
      degree: Degree | null; current_country: string | null; visa_type: VisaType | null;
      parents_permits: 'BOTH' | 'FATHER' | 'MOTHER' | 'NEITHER' | null; checklist_revision: number;
    }>(
      client,
      `SELECT revision, locale, onboarding_version, degree, current_country, visa_type, parents_permits, checklist_revision
       FROM applications WHERE id=$1 FOR UPDATE`,
      [req.application_id],
    );
    if (!app) return { accepted: false, reason: 'STALE_OR_WRONG_CASE' as const };
    const token = hmacToken(ctx.tokenKey, `${input.requestId}:${req.passport_revision}`);
    const ownerId = input.ownerCode === 'Mukter' ? 'owner:mukter' : 'owner:own';
    const actor = input.adminContactId ?? 'admin:web';
    await client.query(
      `INSERT INTO contacts (id, wa_lookup_hmac, cipher_wa_address, created_at, updated_at)
       VALUES ($1, $1, $2, $3, $3) ON CONFLICT (id) DO NOTHING`,
      [actor, actor, input.now],
    );
    await client.query(
      `INSERT INTO admin_principals (contact_id, role, active, created_at)
       VALUES ($1, 'ADMIN', 1, $2) ON CONFLICT (contact_id) DO NOTHING`,
      [actor, input.now],
    );
    const accepted = await approveAssignment(client, {
      requestId: input.requestId,
      token,
      adminContactId: actor,
      ownerId,
      expectedRevision: app.revision,
      now: input.now,
    });
    if (!accepted) return { accepted: false, reason: 'STALE_OR_WRONG_CASE' as const };
    await audit(client, req.application_id, actor, 'OK', input.now);
    if (app.onboarding_version === 3) {
      await activateV3ApplicationAfterApproval(client, {
        applicationId: req.application_id,
        caseId: input.requestId,
        locale: app.locale,
        degree: app.degree,
        currentCountry: app.current_country ?? '',
        visaType: app.visa_type,
        parentsPermits: app.parents_permits,
        checklistRevision: app.checklist_revision,
        fieldKey: ctx.fieldKey,
        keyVersion: ctx.keyVersion,
        tokenKey: ctx.tokenKey,
        portalBaseUrl: ctx.portalBaseUrl ?? 'http://localhost:5173',
        uploadTokenTtlDays: ctx.uploadTokenTtlDays ?? 30,
        now: input.now,
      });
    }
    return { accepted: true, reason: 'OK' as const, applicationId: req.application_id };
  });
  if (result.accepted && 'applicationId' in result && result.applicationId) {
    await notifyPortalUpdate(pool, result.applicationId);
  }
  return { accepted: result.accepted, reason: result.reason };
}

export async function resolvePhoneLinkRequest(
  pool: Pool,
  ctx: Pick<AdminContext, 'waHmacKey' | 'fieldKey' | 'keyVersion' | 'adminAllowlist' | 'tokenKey' | 'portalBaseUrl' | 'uploadTokenTtlDays'>,
  input: {
    readonly fromWa?: string;
    readonly requestId: string;
    readonly token?: string;
    readonly decision: 'APPROVE' | 'REJECT';
    readonly now: string;
  },
): Promise<AdminResult> {
  if (input.fromWa && !ctx.adminAllowlist.includes(input.fromWa)) {
    return { accepted: false, reason: 'UNAUTHORIZED' };
  }
  const res = await withTransaction(pool, async (client) => {
    const req = await queryOne<{
      id: string;
      existing_application_id: string;
      requesting_contact_id: string;
      token_hmac: string;
      state: string;
    }>(
      client,
      `SELECT id, existing_application_id, requesting_contact_id, token_hmac, state
       FROM phone_link_requests WHERE id=$1 FOR UPDATE`,
      [input.requestId],
    );
    if (!req || req.state !== 'PENDING') return { accepted: false, reason: 'NOT_PENDING' as const };
    if (input.token && !safeEqualText(req.token_hmac.slice(0, 12), input.token) && !safeEqualText(req.token_hmac, input.token)) {
      return { accepted: false, reason: 'STALE_OR_WRONG_CASE' as const };
    }
    const newState = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await client.query(
      `UPDATE phone_link_requests SET state=$2, decided_at=$3 WHERE id=$1 AND state='PENDING'`,
      [req.id, newState, input.now],
    );
    if (input.decision === 'APPROVE') {
      await client.query(
        `INSERT INTO contact_applications (contact_id, application_id, authorization_state, relationship, authorized_at)
         VALUES ($1, $2, 'AUTHORIZED', 'SELF', $3)
         ON CONFLICT (contact_id, application_id) DO UPDATE SET authorization_state='AUTHORIZED', authorized_at=$3`,
        [req.requesting_contact_id, req.existing_application_id, input.now],
      );
      await client.query(
        `UPDATE conversations SET selected_application_id=$2, revision=revision+1, updated_at=$3 WHERE contact_id=$1`,
        [req.requesting_contact_id, req.existing_application_id, input.now],
      );
      await client.query(
        `UPDATE applications SET status='ARCHIVED', updated_at=$2
         WHERE id IN (SELECT application_id FROM contact_applications WHERE contact_id=$1 AND application_id<>$2)
           AND status='AWAITING_PHONE_LINK'`,
        [req.requesting_contact_id, req.existing_application_id, input.now],
      );
      const app = await queryOne<{ locale: Locale }>(client, `SELECT locale FROM applications WHERE id=$1`, [req.existing_application_id]);
      const locale = app?.locale ?? 'en';
      const token = await rotateUploadToken(client, {
        applicationId: req.existing_application_id,
        contactId: req.requesting_contact_id,
        tokenKey: ctx.tokenKey,
        ttlDays: ctx.uploadTokenTtlDays ?? 30,
        now: input.now,
      });
      const link = `${(ctx.portalBaseUrl ?? 'http://localhost:5173').replace(/\/+$/, '')}/u/${token.rawToken}`;
      await enqueueOutboxMessage(client, {
        id: `outbox:plink-ok:${req.id}`,
        idempotencyKey: `plink-ok:${req.id}`,
        contactId: req.requesting_contact_id,
        applicationId: req.existing_application_id,
        messageKind: 'PORTAL_LINK',
        payload: t(locale,
          `Your phone number is now linked to your existing application! Upload or update your remaining files here:\n${link}`,
          `আপনার ফোন নম্বরটি আপনার আগের আবেদনের সাথে যুক্ত হয়েছে! এখানে আপনার বাকি নথি আপলোড করুন:\n${link}`),
        fieldKey: ctx.fieldKey,
        keyVersion: ctx.keyVersion,
        now: input.now,
      });
    }
    return { accepted: true, reason: 'OK' as const, applicationId: req.existing_application_id };
  });
  if (res.accepted && 'applicationId' in res && res.applicationId) {
    await notifyPortalUpdate(pool, res.applicationId);
  }
  return { accepted: res.accepted, reason: res.reason };
}
