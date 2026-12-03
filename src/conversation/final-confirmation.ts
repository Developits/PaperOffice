import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Locale } from '../domain/enums.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import { enqueueJob } from '../repositories/ledger.js';
import { enqueueOutboxMessage } from '../repositories/records.js';
import { issueUploadToken } from '../repositories/portal-tokens.js';
import { notifyPortalUpdate } from '../runtime/portal-events.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { hmacToken } from '../security/hmac.js';
import { maskPassport } from '../security/redaction.js';
import { saveField, storeEstimatedCodiceFiscale } from './contact-fields.js';
import { t } from './i18n.js';

export interface FinalConfirmationContext {
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly tokenKey: Buffer;
  readonly portalBaseUrl: string;
  readonly uploadTokenTtlDays?: number;
  readonly now: string;
}

const SUMMARY_FIELDS: readonly { readonly key: string; readonly en: string; readonly bn: string }[] = [
  { key: 'full_name', en: 'Full Name', bn: 'পূর্ণ নাম' },
  { key: 'passport_number', en: 'Passport No.', bn: 'পাসপোর্ট নম্বর' },
  { key: 'nationality', en: 'Nationality', bn: 'জাতীয়তা' },
  { key: 'email', en: 'Email', bn: 'ইমেইল' },
  { key: 'mobile_number', en: 'Mobile', bn: 'মোবাইল' },
  { key: 'present_address', en: 'Present Address', bn: 'বর্তমান ঠিকানা' },
  { key: 'desired_program', en: 'Desired Program', bn: 'পছন্দের প্রোগ্রাম' },
  { key: 'desired_university', en: 'Desired University', bn: 'পছন্দের বিশ্ববিদ্যালয়' },
  { key: 'desired_city', en: 'Desired City', bn: 'পছন্দের শহর' },
  { key: 'ssc_gpa', en: '10th Grade GPA', bn: 'এসএসসি জিপিএ' },
  { key: 'hsc_gpa', en: '12th Grade GPA', bn: 'এইচএসসি জিপিএ' },
  { key: 'bachelor_cgpa', en: 'Bachelor CGPA', bn: 'স্নাতক সিজিপিএ' },
  { key: 'ielts_overall', en: 'IELTS Overall', bn: 'আইইএলটিএস স্কোর' },
];

export async function maybeTriggerFinalConfirmation(
  pool: Pool,
  ctx: FinalConfirmationContext,
  applicationId: string,
): Promise<boolean> {
  const triggered = await withTransaction(pool, async (client) => {
    const app = await queryOne<{
      id: string;
      status: string;
      onboarding_version: number;
      paused: number;
      locale: Locale;
    }>(
      client,
      `SELECT id, status, onboarding_version, paused, locale
       FROM applications WHERE id=$1 FOR UPDATE`,
      [applicationId],
    );
    if (!app || app.onboarding_version !== 3 || app.status !== 'COLLECTING' || app.paused === 1) {
      return false;
    }

    const reqs = await client.query<{
      category: string;
      mandatory: number;
      status: string;
      required_parts_json: string[];
    }>(
      `SELECT category, mandatory, status, required_parts_json
       FROM requirements
       WHERE application_id=$1 AND active=1 AND mandatory=1`,
      [applicationId],
    );
    if (reqs.rows.length === 0) return false;

    for (const req of reqs.rows) {
      if (req.status !== 'SAVED' && req.status !== 'EXEMPT') return false;
      if (req.required_parts_json.some((p) => p === 'STAFF_REVIEW_PENDING' || p === 'STAFF_DEFINED_PENDING')) {
        return false;
      }
    }

    const inFlight = await queryOne<{ cnt: string }>(
      client,
      `SELECT COUNT(*)::text AS cnt
       FROM documents d
       JOIN requirements r ON r.application_id=d.application_id AND r.category=d.category AND r.active=1 AND r.mandatory=1
       WHERE d.application_id=$1 AND d.state IN ('RECEIVED','STAGED','VALIDATED','EXTRACTING','AWAITING_CONFIRMATION','CONFIRMED','SYNCING')`,
      [applicationId],
    );
    if (Number(inFlight?.cnt ?? 0) > 0) return false;

    const existingOpen = await queryOne<{ id: string }>(
      client,
      `SELECT id FROM confirmations WHERE application_id=$1 AND document_id IS NULL AND status='OPEN'`,
      [applicationId],
    );
    if (existingOpen) return false;

    const studentContact = await queryOne<{ contact_id: string }>(
      client,
      `SELECT contact_id FROM contact_applications
       WHERE application_id=$1 AND authorization_state='AUTHORIZED'
       ORDER BY authorized_at ASC NULLS LAST LIMIT 1`,
      [applicationId],
    );
    if (!studentContact) return false;

    const fieldRows = await client.query<{ field_key: string; cipher_confirmed_value: string | null }>(
      `SELECT field_key, cipher_confirmed_value FROM student_fields WHERE application_id=$1`,
      [applicationId],
    );
    const values: Record<string, string> = {};
    for (const row of fieldRows.rows) {
      if (!row.cipher_confirmed_value) continue;
      try {
        values[row.field_key] = decryptField(row.cipher_confirmed_value, ctx.fieldKey);
      } catch {
        // Skip unreadable field.
      }
    }

    const confirmationId = `final:${randomUUID()}`;
    const tokenHmac = hmacToken(ctx.tokenKey, `${confirmationId}:${applicationId}`);
    const shortCode = tokenHmac.slice(0, 8);
    const expiresAt = new Date(new Date(ctx.now).getTime() + 7 * 86_400_000).toISOString();

    await client.query(
      `UPDATE confirmations SET status='CANCELLED', resolved_at=$2
       WHERE contact_id=$1 AND status='OPEN'`,
      [studentContact.contact_id, ctx.now],
    );
    await client.query(
      `INSERT INTO confirmations
         (id, application_id, document_id, contact_id, token_hmac, status,
          cipher_approved_snapshot, expires_at, created_at)
       VALUES ($1, $2, NULL, $3, $4, 'OPEN', $5, $6, $7)`,
      [
        confirmationId,
        applicationId,
        studentContact.contact_id,
        tokenHmac,
        encryptField(JSON.stringify(values), ctx.fieldKey, ctx.keyVersion),
        expiresAt,
        ctx.now,
      ],
    );
    await client.query(
      `UPDATE applications SET status='AWAITING_FINAL_CONFIRMATION', revision=revision+1, updated_at=$2
       WHERE id=$1`,
      [applicationId, ctx.now],
    );

    const token = await issueUploadToken(client, {
      applicationId,
      contactId: studentContact.contact_id,
      tokenKey: ctx.tokenKey,
      ttlDays: ctx.uploadTokenTtlDays ?? 30,
      now: ctx.now,
    });
    const reviewUrl = `${ctx.portalBaseUrl.replace(/\/+$/, '')}/u/${token.rawToken}#review`;

    const lines: string[] = [];
    for (const spec of SUMMARY_FIELDS) {
      const raw = values[spec.key];
      if (!raw) continue;
      const display = spec.key === 'passport_number' ? maskPassport(raw) : raw;
      lines.push(`• ${app.locale === 'bn' ? spec.bn : spec.en}: ${display}`);
    }

    const header = t(
      app.locale,
      'All mandatory documents are uploaded! Please review your extracted details:',
      'আপনার সব বাধ্যতামূলক নথি আপলোড সম্পন্ন হয়েছে! অনুগ্রহ করে নিচের তথ্যগুলো যাচাই করুন:',
    );
    const footer = t(
      app.locale,
      `Tap "Confirm All" below if everything is correct, or open this link to edit:\n${reviewUrl}`,
      `সব তথ্য সঠিক হলে নিচের "Confirm All" বাটনে চাপুন, অথবা সংশোধন করতে এই লিংকে যান:\n${reviewUrl}`,
    );

    await enqueueOutboxMessage(client, {
      id: `outbox:final-confirm:${confirmationId}`,
      idempotencyKey: `final-confirm:${confirmationId}`,
      contactId: studentContact.contact_id,
      applicationId,
      messageKind: 'FINAL_CONFIRMATION_REQUEST',
      payload: `${header}\n\n${lines.join('\n')}\n\n${footer}`,
      buttons: [
        { id: `CONFIRM ${shortCode}`, title: app.locale === 'bn' ? 'সব নিশ্চিত করুন' : 'Confirm All' },
      ],
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      now: ctx.now,
    });

    return true;
  });

  if (triggered) {
    await notifyPortalUpdate(pool, applicationId);
  }
  return triggered;
}

export async function applyFinalConfirmation(
  pool: Pool,
  ctx: FinalConfirmationContext,
  input: {
    readonly applicationId: string;
    readonly contactId: string;
    readonly code: string;
    readonly edits?: Readonly<Record<string, string>>;
  },
): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const outcome = await withTransaction(pool, async (client) => {
    const app = await queryOne<{ id: string; status: string; locale: Locale }>(
      client,
      `SELECT id, status, locale FROM applications WHERE id=$1 FOR UPDATE`,
      [input.applicationId],
    );
    if (!app || app.status !== 'AWAITING_FINAL_CONFIRMATION') {
      return { ok: false, reason: 'NOT_AWAITING_FINAL_CONFIRMATION' };
    }

    const open = await queryOne<{
      id: string;
      token_hmac: string;
      cipher_approved_snapshot: string | null;
      expires_at: Date;
    }>(
      client,
      `SELECT id, token_hmac, cipher_approved_snapshot, expires_at
       FROM confirmations
       WHERE application_id=$1 AND document_id IS NULL AND status='OPEN'
       FOR UPDATE`,
      [input.applicationId],
    );
    if (!open || open.expires_at <= new Date(ctx.now)) {
      return { ok: false, reason: 'CONFIRMATION_NOT_FOUND_OR_EXPIRED' };
    }

    const supplied = input.code.trim().toLowerCase();
    const matches = open.token_hmac.toLowerCase() === supplied
      || open.token_hmac.slice(0, 8).toLowerCase() === supplied;
    if (!matches) {
      return { ok: false, reason: 'INVALID_CONFIRMATION_CODE' };
    }

    const snapshot: Record<string, string> = open.cipher_approved_snapshot
      ? JSON.parse(decryptField(open.cipher_approved_snapshot, ctx.fieldKey)) as Record<string, string>
      : {};

    if (input.edits) {
      for (const [key, value] of Object.entries(input.edits)) {
        const trimmed = value.trim();
        if (trimmed.length === 0 || key === 'passport_number') continue;
        snapshot[key] = trimmed;
        await saveField(client, {
          applicationId: input.applicationId,
          fieldKey: key,
          value: trimmed,
          fieldKeyBytes: ctx.fieldKey,
          now: ctx.now,
        });
      }
    }

    if (snapshot['sex'] === 'M' || snapshot['sex'] === 'F') {
      await storeEstimatedCodiceFiscale(client, {
        applicationId: input.applicationId,
        fieldKeyBytes: ctx.fieldKey,
        now: ctx.now,
        givenName: snapshot['given_names'] ?? '',
        surname: snapshot['surname'] ?? '',
        dateOfBirth: snapshot['date_of_birth'] ?? '',
        birthplaceCode: snapshot['birth_place_code'] ?? '',
        sex: snapshot['sex'],
      });
    }

    await client.query(
      `UPDATE confirmations SET status='CONFIRMED', cipher_approved_snapshot=$2, resolved_at=$3 WHERE id=$1`,
      [open.id, encryptField(JSON.stringify(snapshot), ctx.fieldKey, ctx.keyVersion), ctx.now],
    );
    await client.query(
      `UPDATE applications SET status='COMPLETE', revision=revision+1, updated_at=$2 WHERE id=$1`,
      [input.applicationId, ctx.now],
    );

    const syncJobId = `sync:${open.id}`;
    await client.query(
      `INSERT INTO sync_jobs
         (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint,
          created_at, updated_at)
       VALUES ($1, $2, NULL, $3, 1, 'QUEUED', 'UPLOAD_VERIFIED', $4, $4)
       ON CONFLICT (confirmation_id) DO NOTHING`,
      [syncJobId, input.applicationId, open.id, ctx.now],
    );
    await enqueueJob(client, {
      id: `job:${syncJobId}`,
      idempotencyKey: `sync:${syncJobId}`,
      applicationId: input.applicationId,
      kind: 'sync',
    });

    await enqueueOutboxMessage(client, {
      id: `outbox:final-complete:${open.id}`,
      idempotencyKey: `final-complete:${open.id}`,
      contactId: input.contactId,
      applicationId: input.applicationId,
      messageKind: 'APPLICATION_COMPLETE',
      payload: t(
        app.locale,
        'Your application is complete and all verified details have been saved. You can still use your upload link anytime to add optional documents or upload updated files.',
        'আপনার আবেদন সম্পূর্ণ হয়েছে এবং সব যাচাইকৃত তথ্য সংরক্ষিত হয়েছে। প্রয়োজন হলে আপনার আপলোড লিংক ব্যবহার করে যেকোনো সময় ঐচ্ছিক বা নতুন আপডেটেড নথি পাঠাতে পারবেন।',
      ),
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      now: ctx.now,
    });

    return { ok: true };
  });

  if (outcome.ok) {
    await notifyPortalUpdate(pool, input.applicationId);
  }
  return outcome;
}
