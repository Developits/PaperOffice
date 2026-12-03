import { handleDetails, isDetailsStep } from './onboarding-details.js';
import { handleOnboardingV3Step } from './onboarding-v3.js';
import { applyFinalConfirmation } from './final-confirmation.js';
import { rotateUploadToken } from '../repositories/portal-tokens.js';
import { randomUUID } from 'node:crypto';
import { pilotRecipientAllowed, canonicalPilotAddress } from '../security/live-pilot.js';
import type { Pool, PoolClient } from 'pg';
import type { NormalizedMessage } from './webhook.js';
import type { Degree, Locale, VisaType } from '../domain/enums.js';
import { CATEGORIES } from '../domain/enums.js';
import { buildChecklist } from '../domain/checklist.js';
import { normalizeCountry } from '../domain/countries.js';
import { queryOne, withTransaction } from '../repositories/db.js';
import {
  findOrCreateContact, recordInboundActivity, selectedApplication, setReminderOptIn,
} from '../repositories/contacts.js';
import { acceptInbound } from '../repositories/inbox.js';
import { enqueueJob } from '../repositories/ledger.js';
import { enqueueOutboxMessage, insertApplication, insertRequirements } from '../repositories/records.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { hmacHex, hmacToken, normalizePassportNumber } from '../security/hmac.js';
import { maskPassport } from '../security/redaction.js';
import {
  PRIVACY_NOTICE_VERSION, grantSensitiveMediaConsent, privacyAcknowledged,
  withdrawSensitiveMediaConsent, hasValidSensitiveMediaConsent,
} from './consent.js';
import { handleAdminMessage, parseAdminCommand } from './admin.js';
import { maskPreview, extractionWarnings } from './confirmation.js';
import { mergeConfirmedFields, reserveOrMatchPassportIdentity } from './fields.js';
import {
  REQUIRED_CONTACT_FIELDS, saveField, storeEstimatedCodiceFiscale,
} from './contact-fields.js';
import { buildLocalizedStatusSummary } from '../jobs/batch.js';
import {
  askCountryMessage, askDegreeMessage, askInsideItalyMessage, askVisaTypeMessage,
  askContactFieldMessage, formatAdminAssignmentMessage, formatReviewPreview,
  helpMessage, privacyNoticeMessage, requestPassportMessage, sensitiveMediaConsentMessage, t,
} from './i18n.js';

export interface InboundContext {
  readonly livePilotWaAllowlist?: string;
  readonly waHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly passportHmacKey?: Buffer;
  readonly keyVersion: number;
  readonly tokenKey: Buffer;
  readonly now: string;
  readonly adminAllowlist?: readonly string[];
  readonly sensitiveMediaEnabled?: boolean;
  readonly reviewDeferSeconds?: number;
  readonly tempRetentionDays?: number;
  readonly portalBaseUrl?: string;
  readonly uploadTokenTtlDays?: number;
}

export type InboundOutcomeKind =
  | 'PRIVACY_NOTICE' | 'STOP' | 'STATUS' | 'PRIVACY_ACK' | 'CONSENT_GRANTED'
  | 'ONBOARDING_STEP' | 'CHECKLIST_CREATED' | 'REVIEW_CONFIRMED' | 'REVIEW_EDITED'
  | 'REVIEW_DEFERRED' | 'CONTACT_SAVED' | 'ADMIN_DECISION' | 'REMINDERS_OPT_IN'
  | 'CLASSIFIED' | 'MEDIA_STAGED' | 'POLICY_BLOCKED' | 'DUPLICATE' | 'IGNORED';

export interface InboundOutcome {
  readonly accepted: boolean;
  readonly contactId: string;
  readonly applicationId: string | null;
  readonly kind: InboundOutcomeKind;
}

const GATED_STATUSES = ['AWAITING_OWNER_APPROVAL', 'AWAITING_PHONE_LINK', 'PASSPORT_SYNCING'];

interface AppRow {
  id: string;
  status: string;
  onboarding_step: string | null;
  degree: Degree | null;
  current_country: string | null;
  visa_type: VisaType | null;
  locale: Locale;
  paused: number;
  revision: number;
  checklist_revision: number;
  student_id: string | null;
  owner_id: string | null;
  onboarding_version: number;
  onboarding_pending: Record<string, string>;
}

async function resolveAdminContact(
  client: PoolClient,
  ctx: InboundContext,
): Promise<string | null> {
  const existing = await queryOne<{ contact_id: string }>(
    client,
    `SELECT contact_id FROM admin_principals WHERE role='ADMIN' AND active=1 ORDER BY created_at LIMIT 1`,
    [],
  );
  if (existing !== null) return existing.contact_id;
  const firstAllowlisted = ctx.adminAllowlist?.[0];
  if (!firstAllowlisted) return null;
  const contactId = await findOrCreateContact(client, {
    waAddress: firstAllowlisted,
    waHmacKey: ctx.waHmacKey,
    fieldKey: ctx.fieldKey,
    keyVersion: ctx.keyVersion,
    now: ctx.now,
  });
  await client.query(
    `INSERT INTO admin_principals (contact_id, role, active, created_at)
     VALUES ($1,'ADMIN',1,$2) ON CONFLICT (contact_id) DO NOTHING`,
    [contactId, ctx.now],
  );
  return contactId;
}

async function nextMissingContactField(
  client: PoolClient,
  applicationId: string,
): Promise<'mobile_number' | 'email' | 'present_address' | null> {
  const rows = await client.query<{ field_key: string }>(
    `SELECT field_key FROM student_fields
     WHERE application_id=$1 AND field_key = ANY($2::text[]) AND state IN ('CONFIRMED','SYNC_PENDING','SYNCED')`,
    [applicationId, [...REQUIRED_CONTACT_FIELDS]],
  );
  const have = new Set(rows.rows.map((r) => r.field_key));
  for (const key of REQUIRED_CONTACT_FIELDS) {
    if (!have.has(key)) return key;
  }
  return null;
}

function parseEditPairs(rest: string): Record<string, string> {
  const edits: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_]+)\s*=\s*([^;,\n]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(rest)) !== null) {
    const k = match[1]?.trim().toLowerCase();
    const v = match[2]?.trim();
    if (k && v !== undefined) edits[k] = v;
  }
  return edits;
}

function parseContactCommand(rawText: string): { field: 'mobile_number' | 'email' | 'present_address'; value: string } | null {
  const trimmed = rawText.trim();
  const mobile = /^(?:MOBILE|PHONE|মোবাইল)\s+(.+)$/i.exec(trimmed);
  if (mobile?.[1]) return { field: 'mobile_number', value: mobile[1].trim() };
  const email = /^(?:EMAIL|ইমেইল)\s+([^\s@]+@[^\s@]+\.[^\s@]+)$/i.exec(trimmed);
  if (email?.[1]) return { field: 'email', value: email[1].trim().toLowerCase() };
  const addr = /^(?:ADDRESS|PRESENT_ADDRESS|ঠিকানা)\s+(.+)$/i.exec(trimmed);
  if (addr?.[1]) return { field: 'present_address', value: addr[1].trim() };
  return null;
}

export async function handleInboundMessage(
  pool: Pool,
  ctx: InboundContext,
  event: NormalizedMessage,
): Promise<InboundOutcome> {
  if (!pilotRecipientAllowed(ctx.livePilotWaAllowlist, event.from)) {
    return { accepted: false, contactId: '', applicationId: null, kind: 'POLICY_BLOCKED' };
  }
  if (ctx.livePilotWaAllowlist) event = { ...event, from: canonicalPilotAddress(event.from)! };
  const rawBody = (event.buttonId ?? event.text ?? '').trim();

  // Route admin approval commands before student conversation logic.
  if (parseAdminCommand(rawBody) !== null && ctx.adminAllowlist?.includes(event.from)) {
    const adminResult = await handleAdminMessage(pool, {
      waHmacKey: ctx.waHmacKey,
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      adminAllowlist: ctx.adminAllowlist,
      tokenKey: ctx.tokenKey,
      ...(ctx.portalBaseUrl !== undefined ? { portalBaseUrl: ctx.portalBaseUrl } : {}),
      ...(ctx.uploadTokenTtlDays !== undefined ? { uploadTokenTtlDays: ctx.uploadTokenTtlDays } : {}),
    }, { fromWa: event.from, text: rawBody, now: ctx.now });
    const contactId = await withTransaction(pool, (client) => findOrCreateContact(client, {
      waAddress: event.from, waHmacKey: ctx.waHmacKey, fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion, now: ctx.now,
    }));
    await withTransaction(pool, (client) => acceptInbound(client, {
      messageId: event.messageId,
      contactId,
      applicationId: null,
      kind: 'admin_command',
      summary: 'APPROVE',
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      now: ctx.now,
      jobId: `job:admin:${randomUUID()}`,
      jobKind: 'dispatch',
    }));
    return {
      accepted: adminResult.accepted,
      contactId,
      applicationId: null,
      kind: 'ADMIN_DECISION',
    };
  }

  const deferred: {
    status: { applicationId: string; contactId: string; locale: Locale; messageId: string } | null;
    finalConfirm: { applicationId: string; contactId: string; code: string } | null;
  } = { status: null, finalConfirm: null };

  const outcome = await withTransaction(pool, async (client): Promise<InboundOutcome> => {
    const contactId = await findOrCreateContact(client, {
      waAddress: event.from, waHmacKey: ctx.waHmacKey, fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion, now: ctx.now,
    });
    const existingApplication = await selectedApplication(client, contactId);

    // Strictly deduplicate by provider message ID BEFORE mutating any application state.
    const alreadySeen = await queryOne<{ id: string }>(
      client, 'SELECT id FROM inbound_messages WHERE id=$1', [event.messageId],
    );
    if (alreadySeen !== null) {
      return { accepted: false, contactId, applicationId: existingApplication, kind: 'DUPLICATE' };
    }

    const text = rawBody.toUpperCase();
    let applicationId = existingApplication;
    let kind: InboundOutcomeKind = 'IGNORED';
    let outboxKind: string | null = null;
    let payload = '';
    let outboxButtons: readonly { readonly id: string; readonly title: string }[] | undefined;
    let jobDocumentId: string | null = null;
    let jobKind: 'ingest' | 'extract' | 'sync' | 'dispatch' = 'dispatch';

    const app = existingApplication !== null
      ? await queryOne<AppRow>(
        client,
        `SELECT id, status, onboarding_step, degree, current_country, visa_type,
                locale, paused, revision, checklist_revision, student_id, owner_id, onboarding_version, onboarding_pending
         FROM applications WHERE id=$1 FOR UPDATE`,
        [existingApplication],
      )
      : null;

    const isGated = app !== null && GATED_STATUSES.includes(app.status);
    const isPaused = app !== null && app.paused === 1;

    // 1. STOP always works silently (even while gated or paused).
    if (text === 'STOP') {
      if (applicationId !== null) {
        await setReminderOptIn(client, contactId, applicationId, false, ctx.now);
        await withdrawSensitiveMediaConsent(client, {
          applicationId, contactId, now: ctx.now,
        });
      }
      kind = 'STOP';
    } else if (existingApplication === null && (event.type === 'text' || event.type === 'button')) {
      // 2. New student contact -> create application and show privacy notice.
      applicationId = `app:${randomUUID()}`;
      await insertApplication(client, { id: applicationId, contactId, now: ctx.now });
      outboxKind = 'PRIVACY_NOTICE';
      payload = privacyNoticeMessage();
      kind = 'PRIVACY_NOTICE';
    } else if (app !== null && (event.type === 'image' || event.type === 'document')) {
      // 3. WhatsApp media is never downloaded or staged (prevents WhatsApp account restrictions).
      // Direct the student to their personal Magic Upload Link (or ask them to finish Q&A first).
      kind = 'POLICY_BLOCKED';
      if (!isGated && !isPaused) {
        if (app.owner_id !== null && ['COLLECTING', 'AWAITING_FINAL_CONFIRMATION', 'COMPLETE'].includes(app.status)) {
          const token = await rotateUploadToken(client, {
            applicationId: app.id,
            contactId,
            tokenKey: ctx.tokenKey,
            ttlDays: ctx.uploadTokenTtlDays ?? 30,
            now: ctx.now,
          });
          const link = `${(ctx.portalBaseUrl ?? 'http://localhost:5173').replace(/\/+$/, '')}/u/${token.rawToken}`;
          outboxKind = 'PORTAL_LINK';
          payload = t(app.locale,
            `Please do not send files in WhatsApp. Upload your documents safely using your personal link:\n${link}`,
            `অনুগ্রহ করে হোয়াটসঅ্যাপে ফাইল পাঠাবেন না। আপনার ব্যক্তিগত লিংকের মাধ্যমে নিরাপদে নথি আপলোড করুন:\n${link}`);
        } else {
          outboxKind = 'PORTAL_UPLOAD_GUIDANCE';
          payload = t(app.locale,
            'Please do not send files in WhatsApp. Finish answering the questions first, and we will send you a personal upload link.',
            'অনুগ্রহ করে হোয়াটসঅ্যাপে ফাইল পাঠাবেন না। আগে প্রশ্নগুলোর উত্তর দিন, তারপর আমরা আপনার ব্যক্তিগত আপলোড লিংক পাঠাব।');
        }
      }
    } else if (app !== null && !isGated) {
      // 4. Text / button commands (suppressed completely while awaiting owner approval or passport sync).
      if (isPaused && text !== 'HELP') {
        kind = 'IGNORED';
      } else if (text === 'PRIVACY_ACK' && app.status === 'ONBOARDING' && app.owner_id === null && !(await privacyAcknowledged(client,app.id))) {
        await client.query(
          `UPDATE applications SET status='ONBOARDING', onboarding_step='CONSENT_SENSITIVE', onboarding_version=3,
             privacy_notice_version=$2, privacy_ack_at=$3,
             revision=revision+1, updated_at=$3
           WHERE id=$1 AND status='ONBOARDING'`,
          [app.id, PRIVACY_NOTICE_VERSION, ctx.now],
        );
        outboxKind = 'REQUEST_SENSITIVE_CONSENT';
        payload = sensitiveMediaConsentMessage(app.locale);
        kind = 'PRIVACY_ACK';
      } else if (text === 'CONSENT_SENSITIVE') {
        if (await privacyAcknowledged(client, app.id)) {
          await grantSensitiveMediaConsent(client, {
            applicationId: app.id, contactId, now: ctx.now,
          });
          kind = 'CONSENT_GRANTED';
          if (app.onboarding_version === 3) {
            await client.query(
              `UPDATE applications SET onboarding_step='PASSPORT_NUMBER', revision=revision+1, updated_at=$2 WHERE id=$1`,
              [app.id, ctx.now],
            );
            outboxKind = 'ASK_PASSPORT_NUMBER';
            payload = 'Consent recorded. Please send your Passport Number (e.g. A12345678).';
          } else {
            outboxKind = 'CONSENT_GRANTED';
            payload = t(app.locale, 'Sensitive-media consent recorded.', 'সংবেদনশীল নথির সম্মতি সংরক্ষিত হয়েছে।');
          }
          const pendingQuestion = app.onboarding_step === 'DEGREE' ? askDegreeMessage()
            : app.onboarding_step === 'INSIDE_ITALY' ? askInsideItalyMessage()
              : app.onboarding_step === 'COUNTRY' ? askCountryMessage()
                : app.onboarding_step === 'VISA_TYPE' ? askVisaTypeMessage(true) : null;
          if (pendingQuestion !== null) payload += `\n${pendingQuestion}`;
          if (app.onboarding_step === 'PASSPORT_FIRST') {
            outboxKind = 'REQUEST_PASSPORT';
            payload = 'Please send your PASSPORT bio page first (clear photo or PDF).';
          }
          if (app.onboarding_step === 'READY' && app.status === 'AWAITING_PASSPORT') {
            const counts = await queryOne<{ mandatory: string; optional: string }>(client,
              `SELECT COUNT(*) FILTER (WHERE mandatory=1) AS mandatory,
                      COUNT(*) FILTER (WHERE mandatory=0) AS optional
               FROM requirements WHERE application_id=$1 AND checklist_revision=$2`,
              [app.id, app.checklist_revision]);
            outboxKind = 'REQUEST_PASSPORT';
            payload = requestPassportMessage(Number(counts?.mandatory ?? 0), Number(counts?.optional ?? 0));
          }
        }
      } else if (text === 'REMINDERS ON' || text === 'REMINDER ON') {
        await setReminderOptIn(client, contactId, app.id, true, ctx.now);
        outboxKind = 'REMINDERS_OPT_IN';
        payload = t(app.locale, 'Reminders enabled (every 3 days while incomplete). Reply STOP anytime to opt out.',
          'রিমাইন্ডার চালু হয়েছে (অসম্পূর্ণ থাকলে প্রতি ৩ দিন পর)। বন্ধ করতে যেকোনো সময় STOP লিখুন।');
        kind = 'REMINDERS_OPT_IN';
      } else if (text === 'HELP') {
        outboxKind = 'HELP';
        payload = helpMessage(app.locale);
        kind = 'STATUS';
      } else if (text === 'STATUS' || text === 'MISSING') {
        deferred.status = { applicationId: app.id, contactId, locale: app.locale, messageId: event.messageId };
        kind = 'STATUS';
      } else if (text === 'CONTINUE') {
        // Reactivate any deferred document back to AWAITING_CONFIRMATION.
        await client.query(
          `UPDATE documents SET state='AWAITING_CONFIRMATION', deferred_at=NULL, updated_at=$2
           WHERE application_id=$1 AND state='DEFERRED'`,
          [app.id, ctx.now],
        );
        deferred.status = { applicationId: app.id, contactId, locale: app.locale, messageId: event.messageId };
        kind = 'STATUS';
      } else if (text === 'LATER') {
        const open = await queryOne<{ id: string; document_id: string | null }>(
          client,
          `SELECT id, document_id FROM confirmations WHERE contact_id=$1 AND status='OPEN' FOR UPDATE`,
          [contactId],
        );
        if (open !== null) {
          await client.query(
            `UPDATE confirmations SET status='DEFERRED', resolved_at=$2 WHERE id=$1`,
            [open.id, ctx.now],
          );
          if (open.document_id !== null) {
            await client.query(
              `UPDATE documents SET state='DEFERRED', deferred_at=$2, updated_at=$2 WHERE id=$1`,
              [open.document_id, ctx.now],
            );
          }
          outboxKind = 'REVIEW_DEFERRED';
          payload = t(app.locale, 'Saved for later. Reply CONTINUE when ready.',
            'পরের জন্য রাখা হলো। প্রস্তুত হলে CONTINUE লিখুন।');
          kind = 'REVIEW_DEFERRED';
        }
      } else if (text.startsWith('CONFIRM ') && app.onboarding_version === 3 && app.status === 'AWAITING_FINAL_CONFIRMATION') {
        const suppliedCode = rawBody.slice('CONFIRM '.length).trim();
        deferred.finalConfirm = { applicationId: app.id, contactId, code: suppliedCode };
        kind = 'REVIEW_CONFIRMED';
      } else if (text.startsWith('CONFIRM ')) {
        const suppliedCode = rawBody.slice('CONFIRM '.length).trim().toLowerCase();
        const open = await queryOne<{
          id: string; document_id: string | null; extraction_id: string | null;
          document_revision: number | null; token_hmac: string;
          cipher_approved_snapshot: string | null; expires_at: Date;
        }>(
          client,
          `SELECT id, document_id, extraction_id, document_revision, token_hmac,
                  cipher_approved_snapshot, expires_at
           FROM confirmations WHERE contact_id=$1 AND application_id=$2 AND status='OPEN' FOR UPDATE`,
          [contactId, app.id],
        );
        const matchesCode = open !== null
          && (open.token_hmac.toLowerCase() === suppliedCode
              || open.token_hmac.slice(0, 8).toLowerCase() === suppliedCode);
        if (open !== null && matchesCode && open.expires_at > new Date(ctx.now)) {
          const snapshot = open.cipher_approved_snapshot
            ? JSON.parse(decryptField(open.cipher_approved_snapshot, ctx.fieldKey)) as Record<string, unknown>
            : {};
          const reviewDoc = open.document_id
            ? await queryOne<{ category: string | null }>(client, 'SELECT category FROM documents WHERE id=$1', [open.document_id])
            : null;
          const reviewName = typeof snapshot['full_name'] === 'string' && snapshot['full_name'].trim()
            ? snapshot['full_name'].trim() : `${String(snapshot['given_names'] ?? '')} ${String(snapshot['surname'] ?? '')}`.trim();
          const reviewNationality = typeof snapshot['nationality'] === 'string' ? snapshot['nationality'].trim().toUpperCase() : '';
          const reviewNumber = typeof snapshot['passport_number'] === 'string' ? snapshot['passport_number'].trim() : '';
          if (reviewDoc?.category === 'PASSPORT' && (!reviewName || reviewNumber.length < 4 || normalizeCountry(reviewNationality).code === null)) {
            // Leave the exact revision OPEN so the documented EDIT command can repair missing identity.
            outboxKind = 'PASSPORT_NEEDS_CLARIFICATION';
            payload = `Passport nationality, full name, or passport number could not be resolved. Reply EDIT ${suppliedCode} full_name=...;passport_number=...;nationality=... or contact staff.`;
            kind = 'POLICY_BLOCKED';
          } else {
          await client.query(
            `UPDATE confirmations SET status='CONFIRMED', resolved_at=$2 WHERE id=$1`,
            [open.id, ctx.now],
          );
          await mergeConfirmedFields(client, {
            applicationId: app.id,
            documentId: open.document_id,
            confirmationId: open.id,
            values: snapshot,
            fieldKey: ctx.fieldKey,
            keyVersion: ctx.keyVersion,
            now: ctx.now,
          });

          const docRow = open.document_id
            ? await queryOne<{ category: string | null }>(
              client, 'SELECT category FROM documents WHERE id=$1', [open.document_id],
            )
            : null;
          const docCategory = docRow?.category ?? 'UNKNOWN';

          if (docCategory === 'PASSPORT' && (app.status === 'AWAITING_PASSPORT' || app.status === 'PASSPORT_PENDING')) {
            const rawNat = typeof snapshot['nationality'] === 'string' ? snapshot['nationality'].trim().toUpperCase() : '';
            const nationality: string | null = rawNat.length === 3 ? rawNat : normalizeCountry(rawNat).code;
            const passportNumber = typeof snapshot['passport_number'] === 'string' ? snapshot['passport_number'].trim() : '';
            const fullName = typeof snapshot['full_name'] === 'string' && snapshot['full_name'].trim().length > 0
              ? snapshot['full_name'].trim()
              : `${String(snapshot['given_names'] ?? '')} ${String(snapshot['surname'] ?? '')}`.trim();
            const issuingCountry = typeof snapshot['issuing_country'] === 'string' && snapshot['issuing_country'].trim().length > 0
              ? snapshot['issuing_country'].trim().toUpperCase()
              : (nationality ?? 'UNK');

            if (nationality === null || passportNumber.length < 4 || fullName.length === 0) {
              await client.query(
                `UPDATE applications SET status='PASSPORT_PENDING', revision=revision+1, updated_at=$2 WHERE id=$1`,
                [app.id, ctx.now],
              );
              outboxKind = 'PASSPORT_NEEDS_CLARIFICATION';
              payload = 'Passport nationality, full name, or passport number could not be resolved. Please reply EDIT or contact staff.';
            } else {
              const reserved = await reserveOrMatchPassportIdentity(client, {
                applicationId: app.id,
                passportNumber,
                issuingCountry,
                fullName,
                passportHmacKey: ctx.passportHmacKey ?? ctx.waHmacKey,
                fieldKey: ctx.fieldKey,
                keyVersion: ctx.keyVersion,
                now: ctx.now,
              });
              if (reserved.status === 'DUPLICATE_STAFF_REVIEW') {
                // Silent pause for staff linking; never disclose existing record.
                kind = 'REVIEW_CONFIRMED';
              } else {
                const nextLocale: Locale = nationality === 'BGD' ? 'bn' : 'en';
                const passportRev = open.document_revision ?? 1;
                const requestId = `ownerreq:${app.id}:${passportRev}`;
                const requestToken = hmacToken(ctx.tokenKey, `${requestId}:${passportRev}`);
                const expiresAt = new Date(new Date(ctx.now).getTime() + 7 * 86_400_000).toISOString();

                await client.query(
                  `UPDATE applications
                   SET student_id=$2, status='AWAITING_OWNER_APPROVAL',
                       confirmed_nationality=$3, locale=$4, revision=revision+1, updated_at=$5
                   WHERE id=$1`,
                  [app.id, reserved.studentId, nationality, nextLocale, ctx.now],
                );
                await client.query(
                  `UPDATE documents SET state='CONFIRMED', confirmed_at=$2, updated_at=$2 WHERE id=$1`,
                  [open.document_id, ctx.now],
                );
                await client.query(
                  `UPDATE outbox SET state='CANCELLED', updated_at=$2
                   WHERE application_id=$1 AND recipient_role='STUDENT' AND state IN ('QUEUED','RETRY')`,
                  [app.id, ctx.now],
                );
                await client.query(
                  `INSERT INTO owner_assignment_requests
                     (id, application_id, passport_document_id, passport_revision, token_hmac, state, created_at, expires_at)
                   VALUES ($1,$2,$3,$4,$5,'PENDING',$6,$7)
                   ON CONFLICT (application_id, passport_document_id, passport_revision) DO NOTHING`,
                  [requestId, app.id, open.document_id, passportRev, requestToken, ctx.now, expiresAt],
                );
                const adminContactId = await resolveAdminContact(client, ctx);
                if (adminContactId !== null) {
                  const adminText = formatAdminAssignmentMessage({
                    requestId,
                    token: requestToken,
                    fullName,
                    nationality,
                    degree: app.degree ?? 'UNKNOWN',
                    country: app.current_country ?? 'UNKNOWN',
                    visaType: app.visa_type ?? 'UNKNOWN',
                    passportMasked: maskPassport(passportNumber),
                  });
                  await enqueueOutboxMessage(client, {
                    id: `outbox:admin:${requestId}`,
                    idempotencyKey: `admin:${requestId}`,
                    contactId: adminContactId,
                    applicationId: app.id,
                    messageKind: 'OWNER_ASSIGNMENT',
                    recipientRole: 'ADMIN',
                    payload: adminText,
                    fieldKey: ctx.fieldKey,
                    keyVersion: ctx.keyVersion,
                    now: ctx.now,
                  });
                }
              }
            }
          } else if (docCategory === 'PASSPORT' && app.status === 'PASSPORT_RECOVERY' && app.owner_id !== null) {
            const passportNumber = typeof snapshot['passport_number'] === 'string' ? snapshot['passport_number'].trim() : '';
            const rawNat = typeof snapshot['nationality'] === 'string' ? snapshot['nationality'].trim().toUpperCase() : '';
            const nationality = rawNat.length === 3 ? rawNat : normalizeCountry(rawNat).code;
            const fullName = typeof snapshot['full_name'] === 'string' && snapshot['full_name'].trim().length > 0
              ? snapshot['full_name'].trim()
              : `${String(snapshot['given_names'] ?? '')} ${String(snapshot['surname'] ?? '')}`.trim();
            const existingIdentity = app.student_id !== null
              ? await queryOne<{ passport_lookup_hmac: string }>(
                client,
                `SELECT passport_lookup_hmac FROM passport_identities
                 WHERE student_id=$1 AND status='CURRENT' LIMIT 1`,
                [app.student_id],
              )
              : null;
            const newHmac = passportNumber.length >= 4
              ? hmacHex(ctx.passportHmacKey ?? ctx.waHmacKey, normalizePassportNumber(passportNumber))
              : null;
            const identityChanged = existingIdentity !== null && newHmac !== null
              && existingIdentity.passport_lookup_hmac !== newHmac;

            if (identityChanged) {
              // PRD §4 step 5: if identity changes during passport recovery, invalidate owner
              // assignment and re-enter the silent admin approval gate.
              const passportRev = (open.document_revision ?? 1) + 1;
              const requestId = `ownerreq:${app.id}:recovery:${passportRev}:${randomUUID().slice(0, 6)}`;
              const requestToken = hmacToken(ctx.tokenKey, `${requestId}:${passportRev}`);
              const expiresAt = new Date(new Date(ctx.now).getTime() + 7 * 86_400_000).toISOString();
              const nextLocale: Locale = nationality === 'BGD' ? 'bn' : 'en';

              await client.query(
                `UPDATE owner_assignment_requests SET state='CANCELLED'
                 WHERE application_id=$1 AND state='PENDING'`,
                [app.id],
              );
              await client.query(
                `UPDATE applications
                 SET owner_id=NULL, owner_approved_at=NULL, status='AWAITING_OWNER_APPROVAL',
                     confirmed_nationality=COALESCE($2, confirmed_nationality), locale=$3,
                     revision=revision+1, updated_at=$4
                 WHERE id=$1`,
                [app.id, nationality, nextLocale, ctx.now],
              );
              await client.query(
                `UPDATE documents SET state='CONFIRMED', confirmed_at=$2, updated_at=$2 WHERE id=$1`,
                [open.document_id, ctx.now],
              );
              await client.query(
                `UPDATE outbox SET state='CANCELLED', updated_at=$2
                 WHERE application_id=$1 AND recipient_role='STUDENT' AND state IN ('QUEUED','RETRY')`,
                [app.id, ctx.now],
              );
              await client.query(
                `INSERT INTO owner_assignment_requests
                   (id, application_id, passport_document_id, passport_revision, token_hmac, state, created_at, expires_at)
                 VALUES ($1,$2,$3,$4,$5,'PENDING',$6,$7)
                 ON CONFLICT (application_id, passport_document_id, passport_revision) DO NOTHING`,
                [requestId, app.id, open.document_id, passportRev, requestToken, ctx.now, expiresAt],
              );
              const adminContactId = await resolveAdminContact(client, ctx);
              if (adminContactId !== null) {
                const adminText = formatAdminAssignmentMessage({
                  requestId,
                  token: requestToken,
                  fullName: fullName || 'Unknown',
                  nationality: nationality ?? 'UNK',
                  degree: app.degree ?? 'UNKNOWN',
                  country: app.current_country ?? 'UNKNOWN',
                  visaType: app.visa_type ?? 'UNKNOWN',
                  passportMasked: maskPassport(passportNumber),
                });
                await enqueueOutboxMessage(client, {
                  id: `outbox:admin:${requestId}`,
                  idempotencyKey: `admin:${requestId}`,
                  contactId: adminContactId,
                  applicationId: app.id,
                  messageKind: 'OWNER_ASSIGNMENT',
                  recipientRole: 'ADMIN',
                  payload: adminText,
                  fieldKey: ctx.fieldKey,
                  keyVersion: ctx.keyVersion,
                  now: ctx.now,
                });
              }
            } else if (app.onboarding_version === 2 && (!app.current_country || !app.degree)) {
              await client.query(`UPDATE documents SET state='CONFIRMED',confirmed_at=$2,updated_at=$2 WHERE id=$1`,[open.document_id,ctx.now]);
              await client.query(`UPDATE applications SET status='ONBOARDING',onboarding_step='RESIDENCE',revision=revision+1,updated_at=$2 WHERE id=$1`,[app.id,ctx.now]);
              outboxKind='ONBOARDING_COUNTRY';
              payload=askCountryMessage(app.locale);
            } else {
              await client.query(
                `UPDATE applications SET status='PASSPORT_SYNCING', revision=revision+1, updated_at=$2 WHERE id=$1`,
                [app.id, ctx.now],
              );
              await client.query(
                `UPDATE documents SET state='CONFIRMED', confirmed_at=$2, updated_at=$2 WHERE id=$1`,
                [open.document_id, ctx.now],
              );
              const syncJobId = `sync:${open.id}`;
              await client.query(
                `INSERT INTO sync_jobs
                   (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
                 VALUES ($1,$2,$3,$4,$5,'QUEUED','CONFIRMED',$6,$6) ON CONFLICT (confirmation_id) DO NOTHING`,
                [syncJobId, app.id, open.document_id, open.id, open.document_revision ?? 1, ctx.now],
              );
              jobKind = 'sync';
              jobDocumentId = open.document_id;
            }
          } else if (open.document_id !== null && (app.status === 'COLLECTING' || app.status === 'COMPLETE')) {
            await client.query(
              `UPDATE documents SET state='CONFIRMED', confirmed_at=$2, updated_at=$2 WHERE id=$1`,
              [open.document_id, ctx.now],
            );
            const syncJobId = `sync:${open.id}`;
            await client.query(
              `INSERT INTO sync_jobs
                 (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
               VALUES ($1,$2,$3,$4,$5,'QUEUED','CONFIRMED',$6,$6) ON CONFLICT (confirmation_id) DO NOTHING`,
              [syncJobId, app.id, open.document_id, open.id, open.document_revision ?? 1, ctx.now],
            );
            jobKind = 'sync';
            jobDocumentId = open.document_id;
          }
          kind = 'REVIEW_CONFIRMED';
          }
        }
      } else if (text.startsWith('EDIT ')) {
        const rest = rawBody.slice('EDIT '.length).trim();
        const firstSpace = rest.indexOf(' ');
        const suppliedCode = (firstSpace === -1 ? rest : rest.slice(0, firstSpace)).trim().toLowerCase();
        const edits = firstSpace === -1 ? {} : parseEditPairs(rest.slice(firstSpace + 1));
        const open = await queryOne<{
          id: string; document_id: string | null; extraction_id: string | null;
          document_revision: number | null; token_hmac: string;
          cipher_approved_snapshot: string | null; expires_at: Date;
        }>(
          client,
          `SELECT id, document_id, extraction_id, document_revision, token_hmac,
                  cipher_approved_snapshot, expires_at
           FROM confirmations WHERE contact_id=$1 AND application_id=$2 AND status='OPEN' FOR UPDATE`,
          [contactId, app.id],
        );
        const matchesCode = open !== null
          && (open.token_hmac.toLowerCase() === suppliedCode
              || open.token_hmac.slice(0, 8).toLowerCase() === suppliedCode);
        if (open !== null && matchesCode && open.expires_at > new Date(ctx.now) && Object.keys(edits).length > 0) {
          const prev = open.cipher_approved_snapshot
            ? JSON.parse(decryptField(open.cipher_approved_snapshot, ctx.fieldKey)) as Record<string, unknown>
            : {};
          const merged = { ...prev, ...edits };
          const nextRev = (open.document_revision ?? 1) + 1;
          await client.query(
            `UPDATE confirmations SET status='CANCELLED', resolved_at=$2 WHERE id=$1`,
            [open.id, ctx.now],
          );
          const newId = `review:${randomUUID()}`;
          const newToken = hmacToken(ctx.tokenKey, `${newId}:${nextRev}`);
          const ttl = ctx.reviewDeferSeconds ?? 600;
          await client.query(
            `INSERT INTO confirmations
               (id, application_id, document_id, extraction_id, document_revision, contact_id,
                token_hmac, status, cipher_approved_snapshot, expires_at, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'OPEN',$8,$9,$10)`,
            [newId, app.id, open.document_id, open.extraction_id, nextRev, contactId,
              newToken, encryptField(JSON.stringify(merged), ctx.fieldKey, ctx.keyVersion),
              new Date(new Date(ctx.now).getTime() + ttl * 1000).toISOString(), ctx.now],
          );
          const docRow = open.document_id
            ? await queryOne<{ category: string | null }>(client, 'SELECT category FROM documents WHERE id=$1', [open.document_id])
            : null;
          outboxKind = 'REVIEW_PREVIEW';
          payload = formatReviewPreview(
            app.status === 'COLLECTING' || app.status === 'COMPLETE' ? app.locale : 'en',
            docRow?.category ?? 'DOCUMENT',
            newToken.slice(0, 8).toUpperCase(),
            maskPreview(merged),
            await extractionWarnings(client, open.extraction_id, ctx.fieldKey),
          );
          kind = 'REVIEW_EDITED';
        }
      } else if (text.startsWith('TYPE ')) {
        const parts = rawBody.slice('TYPE '.length).trim().toUpperCase().split(/\s+/);
        const category = parts[0] ?? '';
        const partCode = parts[1];
        const sponsorRule = category === 'SPONSOR_DOCUMENTS'
          ? await queryOne<{ required_parts_json: string[] }>(client, `SELECT required_parts_json FROM requirements WHERE application_id=$1 AND category='SPONSOR_DOCUMENTS' AND active=1`,[app.id]) : null;
        const sponsorPartAllowed = category !== 'SPONSOR_DOCUMENTS' || (partCode !== undefined && !partCode.startsWith('STAFF_') && sponsorRule?.required_parts_json.includes(partCode));
        if ((CATEGORIES as readonly string[]).includes(category) && sponsorPartAllowed) {
          const unclassified = await queryOne<{ id: string }>(
            client,
            `SELECT id FROM documents WHERE application_id=$1 AND state='NEEDS_CLASSIFICATION'
             ORDER BY queue_sequence NULLS LAST, created_at LIMIT 1 FOR UPDATE`,
            [app.id],
          );
          if (unclassified !== null) {
            await client.query(
              `UPDATE documents SET category=$2, state='STAGED', updated_at=$3 WHERE id=$1`,
              [unclassified.id, category, ctx.now],
            );
            if (partCode && (category === 'SPONSOR_DOCUMENTS' || ['FRONT', 'BACK', 'FATHER', 'MOTHER', 'SINGLE'].includes(partCode))) {
              await client.query(
                `UPDATE document_parts SET part_code=$2 WHERE document_id=$1 AND part_code='SINGLE'`,
                [unclassified.id, partCode],
              );
            }
            jobKind = 'extract';
            jobDocumentId = unclassified.id;
            kind = 'CLASSIFIED';
          }
        }
      } else if (app.onboarding_version === 3 && app.status === 'ONBOARDING' && app.onboarding_step && app.onboarding_step !== 'CONSENT_SENSITIVE') {
        const adminContactId = await resolveAdminContact(client, ctx);
        const v3 = await handleOnboardingV3Step(client, app, {
          waHmacKey: ctx.waHmacKey,
          passportHmacKey: ctx.passportHmacKey ?? ctx.waHmacKey,
          fieldKey: ctx.fieldKey,
          keyVersion: ctx.keyVersion,
          tokenKey: ctx.tokenKey,
          portalBaseUrl: ctx.portalBaseUrl ?? 'http://localhost:5173',
          uploadTokenTtlDays: ctx.uploadTokenTtlDays ?? 30,
          adminContactId,
          now: ctx.now,
        }, contactId, rawBody);
        outboxKind = v3.outboxKind;
        payload = v3.payload;
        outboxButtons = v3.buttons;
        if (v3.targetApplicationId) applicationId = v3.targetApplicationId;
        kind = 'ONBOARDING_STEP';
      } else if ((text === 'LINK' || text === 'UPLOAD' || text === 'UPDATE') && app.owner_id !== null) {
        const token = await rotateUploadToken(client, {
          applicationId: app.id,
          contactId,
          tokenKey: ctx.tokenKey,
          ttlDays: ctx.uploadTokenTtlDays ?? 30,
          now: ctx.now,
        });
        const link = `${(ctx.portalBaseUrl ?? 'http://localhost:5173').replace(/\/+$/, '')}/u/${token.rawToken}`;
        outboxKind = 'PORTAL_LINK';
        payload = t(app.locale,
          `Here is your personal document upload link:\n${link}`,
          `এখানে আপনার ব্যক্তিগত নথি আপলোড লিংক:\n${link}`);
        kind = 'STATUS';
      } else if (app.onboarding_version === 2 && (app.status === 'COLLECTING' || app.status === 'COMPLETE') && isDetailsStep(app.onboarding_step)) {
        payload = await handleDetails(client, app, ctx, contactId, rawBody);
        outboxKind = 'ONBOARDING_DETAILS';
        kind = 'ONBOARDING_STEP';
      } else if (app.onboarding_version === 2 && app.owner_id !== null && ['RESIDENCE','RESIDENCE_CONFIRM','DEGREE_V2','DEGREE_CONFIRM'].includes(app.onboarding_step ?? '')) {
        const step = app.onboarding_step;
        const routeToken = hmacToken(ctx.tokenKey, randomUUID()).slice(0,16);
        const confirmsResidence = text === `CONFIRM_RESIDENCE ${app.onboarding_pending['token']?.toUpperCase()}`;
        const confirmsDegree = text === `CONFIRM_DEGREE ${app.onboarding_pending['token']?.toUpperCase()}`;
        if (step === 'RESIDENCE' || (step === 'RESIDENCE_CONFIRM' && !confirmsResidence)) {
          const country = normalizeCountry(rawBody).code;
          if (country) {
            await client.query(`UPDATE applications SET onboarding_pending=$2,onboarding_step='RESIDENCE_CONFIRM',revision=revision+1 WHERE id=$1`, [app.id, JSON.stringify({ country, token: routeToken })]);
            outboxKind = 'RESIDENCE_REVIEW';
            payload = t(app.locale, `Current residence: ${country}. Reply CONFIRM_RESIDENCE ${routeToken} or send a correction.`, `বর্তমান বসবাসের দেশ: ${country}। সঠিক হলে CONFIRM_RESIDENCE ${routeToken} লিখুন অথবা সংশোধন করুন।`);
          }
        } else if (step === 'RESIDENCE_CONFIRM' && confirmsResidence && app.onboarding_pending['country']) {
          await client.query(`UPDATE applications SET current_country=$2,onboarding_pending='{}',onboarding_step='DEGREE_V2',revision=revision+1 WHERE id=$1`, [app.id, app.onboarding_pending['country']]);
          outboxKind = 'ONBOARDING_DEGREE';
          payload = t(app.locale, askDegreeMessage(), 'কোন ডিগ্রির জন্য আবেদন করবেন? BACHELOR অথবা MASTER লিখুন।');
        } else if ((step === 'DEGREE_V2' || step === 'DEGREE_CONFIRM') && (text === 'BACHELOR' || text === 'MASTER')) {
          await client.query(`UPDATE applications SET onboarding_pending=$2,onboarding_step='DEGREE_CONFIRM',revision=revision+1 WHERE id=$1`, [app.id, JSON.stringify({ degree: text, token: routeToken })]);
          outboxKind = 'DEGREE_REVIEW';
          payload = t(app.locale, `Desired degree: ${text}. Reply CONFIRM_DEGREE ${routeToken} or send a correction.`, `কাঙ্ক্ষিত ডিগ্রি: ${text}। সঠিক হলে CONFIRM_DEGREE ${routeToken} লিখুন অথবা সংশোধন করুন।`);
        } else if (step === 'DEGREE_CONFIRM' && confirmsDegree && ['BACHELOR','MASTER'].includes(app.onboarding_pending['degree'] ?? '') && app.current_country) {
          const confirmed = await queryOne<{ id: string; document_id: string; document_revision: number }>(client, `SELECT c.id,c.document_id,c.document_revision FROM confirmations c JOIN documents d ON d.id=c.document_id WHERE c.application_id=$1 AND c.status='CONFIRMED' AND d.category='PASSPORT' AND d.state='CONFIRMED' ORDER BY c.created_at DESC LIMIT 1`, [app.id]);
          if (confirmed) {
            await client.query(`UPDATE applications SET degree=$2,status='PASSPORT_SYNCING',onboarding_step='POST_PASSPORT',onboarding_pending='{}',revision=revision+1 WHERE id=$1`, [app.id, app.onboarding_pending['degree']]);
            const syncId = `sync:${confirmed.id}`;
            await client.query(`INSERT INTO sync_jobs(id,application_id,document_id,confirmation_id,target_revision,state,checkpoint,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'QUEUED','CONFIRMED',$6,$6) ON CONFLICT(confirmation_id) DO NOTHING`, [syncId,app.id,confirmed.document_id,confirmed.id,confirmed.document_revision,ctx.now]);
            await enqueueJob(client, { id: `job:${syncId}`, idempotencyKey: `sync:${syncId}`, applicationId: app.id, documentId: confirmed.document_id, kind: 'sync' });
          } else {
            await client.query(`UPDATE applications SET degree=$2,status='PASSPORT_RECOVERY',onboarding_step='POST_PASSPORT',onboarding_pending='{}',revision=revision+1 WHERE id=$1`,[app.id,app.onboarding_pending['degree']]);
            outboxKind='PASSPORT_RECOVERY_REQUEST';
            payload=t(app.locale,'Your confirmed passport upload is no longer available. Please send a fresh passport bio page for review and confirmation.','আপনার নিশ্চিত পাসপোর্ট ফাইলটি আর উপলব্ধ নেই। যাচাই ও নিশ্চিত করার জন্য আবার পাসপোর্টের বায়ো পেজ পাঠান।');
          }
        }
        kind = 'ONBOARDING_STEP';
      } else if (app.onboarding_step === 'DEGREE' && (text === 'BACHELOR' || text === 'MASTER')) {
        await client.query(
          `UPDATE applications SET degree=$2, onboarding_step='INSIDE_ITALY',
             revision=revision+1, updated_at=$3 WHERE id=$1`,
          [app.id, text, ctx.now],
        );
        outboxKind = 'ONBOARDING_LOCATION';
        payload = askInsideItalyMessage();
        kind = 'ONBOARDING_STEP';
      } else if (app.onboarding_step === 'INSIDE_ITALY' && (text === 'YES' || text === 'NO')) {
        if (text === 'YES') {
          await client.query(
            `UPDATE applications SET current_country='ITA', onboarding_step='VISA_TYPE',
               revision=revision+1, updated_at=$2 WHERE id=$1`,
            [app.id, ctx.now],
          );
          outboxKind = 'ONBOARDING_VISA';
          payload = askVisaTypeMessage(true);
        } else {
          await client.query(
            `UPDATE applications SET onboarding_step='COUNTRY', revision=revision+1, updated_at=$2 WHERE id=$1`,
            [app.id, ctx.now],
          );
          outboxKind = 'ONBOARDING_COUNTRY';
          payload = askCountryMessage();
        }
        kind = 'ONBOARDING_STEP';
      } else if (app.onboarding_step === 'COUNTRY') {
        const iso = normalizeCountry(rawBody).code;
        if (iso !== null && app.degree !== null) {
          const nextRev = app.checklist_revision + 1;
          const built = buildChecklist({ degree: app.degree, visaType: 'OUTSIDE_ITALY' }, nextRev);
          if (built.status === 'READY') {
            await insertRequirements(client, app.id, built.rules);
            await client.query(
              `UPDATE applications SET current_country=$2, visa_type='OUTSIDE_ITALY',
                 checklist_revision=$3, onboarding_step='READY', status='AWAITING_PASSPORT',
                 revision=revision+1, updated_at=$4 WHERE id=$1`,
              [app.id, iso, nextRev, ctx.now],
            );
            const mand = built.rules.filter((r) => r.mandatory).length;
            const opt = built.rules.filter((r) => !r.mandatory).length;
            outboxKind = 'REQUEST_PASSPORT';
            payload = requestPassportMessage(mand, opt);
            kind = 'CHECKLIST_CREATED';
          }
        }
      } else if (app.onboarding_step === 'VISA_TYPE' && app.degree !== null) {
        const visaMap: Readonly<Record<string, VisaType>> = {
          FAMILY: 'ITALY_FAMILY',
          ITALY_FAMILY: 'ITALY_FAMILY',
          ASYLUM: 'ITALY_ASYLUM',
          ITALY_ASYLUM: 'ITALY_ASYLUM',
          OTHER: 'UNSPECIFIED',
          UNSPECIFIED: 'UNSPECIFIED',
        };
        const chosen = visaMap[text];
        if (chosen === 'UNSPECIFIED') {
          await client.query(
            `UPDATE applications SET visa_type='UNSPECIFIED', paused=1, paused_reason='UNSPECIFIED_VISA',
               revision=revision+1, updated_at=$2 WHERE id=$1`,
            [app.id, ctx.now],
          );
          outboxKind = 'STAFF_ROUTED';
          payload = 'Your visa category requires staff review. A team member will assist you shortly.';
          kind = 'ONBOARDING_STEP';
        } else if (chosen !== undefined) {
          const nextRev = app.checklist_revision + 1;
          const built = buildChecklist({ degree: app.degree, visaType: chosen }, nextRev);
          if (built.status === 'READY') {
            await insertRequirements(client, app.id, built.rules);
            await client.query(
              `UPDATE applications SET visa_type=$2, checklist_revision=$3, onboarding_step='READY',
                 status='AWAITING_PASSPORT', revision=revision+1, updated_at=$4 WHERE id=$1`,
              [app.id, chosen, nextRev, ctx.now],
            );
            const mand = built.rules.filter((r) => r.mandatory).length;
            const opt = built.rules.filter((r) => !r.mandatory).length;
            outboxKind = 'REQUEST_PASSPORT';
            payload = requestPassportMessage(mand, opt);
            kind = 'CHECKLIST_CREATED';
          }
        }
      } else if (app.status === 'COLLECTING' || app.status === 'COMPLETE') {
        const parsedContact = parseContactCommand(rawBody);
        if (parsedContact !== null) {
          await saveField(client, {
            applicationId: app.id,
            fieldKey: parsedContact.field,
            value: parsedContact.value,
            fieldKeyBytes: ctx.fieldKey,
            now: ctx.now,
          });
          // Create field-only confirmation + sync job to update the same Sheets row.
          const confId = `review:contact:${randomUUID()}`;
          await client.query(
            `INSERT INTO confirmations
               (id, application_id, document_id, document_revision, contact_id,
                token_hmac, status, cipher_approved_snapshot, expires_at, created_at, resolved_at)
             VALUES ($1,$2,NULL,1,$3,$4,'CONFIRMED',$5,$6,$6,$6)`,
            [confId, app.id, contactId, hmacToken(ctx.tokenKey, `${confId}:1`),
              encryptField(JSON.stringify({ [parsedContact.field]: parsedContact.value }), ctx.fieldKey, ctx.keyVersion),
              ctx.now],
          );
          const syncJobId = `sync:${confId}`;
          await client.query(
            `INSERT INTO sync_jobs
               (id, application_id, document_id, confirmation_id, target_revision, state, checkpoint, created_at, updated_at)
             VALUES ($1,$2,NULL,$3,1,'QUEUED','UPLOAD_VERIFIED',$4,$4)`,
            [syncJobId, app.id, confId, ctx.now],
          );
          await enqueueJob(client, {
            id: `job:${syncJobId}`,
            idempotencyKey: `sync:${syncJobId}`,
            applicationId: app.id,
            kind: 'sync',
          });

          const nextMissing = await nextMissingContactField(client, app.id);
          if (nextMissing !== null) {
            outboxKind = 'CONTACT_QUESTION';
            payload = askContactFieldMessage(app.locale, nextMissing);
          } else {
            // Compute non-blocking estimated Codice Fiscale when valid inputs exist.
            const sf = await client.query<{ field_key: string; cipher_confirmed_value: string }>(
              `SELECT field_key, cipher_confirmed_value FROM student_fields
               WHERE application_id=$1 AND field_key IN ('given_names','surname','date_of_birth','sex','birth_place_code')`,
              [app.id],
            );
            const map = new Map(sf.rows.map((r) => [r.field_key, decryptField(r.cipher_confirmed_value, ctx.fieldKey)]));
            const sexVal = map.get('sex');
            await storeEstimatedCodiceFiscale(client, {
              applicationId: app.id,
              fieldKeyBytes: ctx.fieldKey,
              now: ctx.now,
              givenName: map.get('given_names') ?? '',
              surname: map.get('surname') ?? '',
              dateOfBirth: map.get('date_of_birth') ?? '',
              sex: sexVal === 'F' ? 'F' : 'M',
              birthplaceCode: map.get('birth_place_code') ?? '',
            });
            outboxKind = 'CONTACT_COMPLETE';
            payload = t(app.locale,
              'Contact details saved! You can now send your remaining documents in any order.',
              'যোগাযোগের তথ্য সংরক্ষিত হয়েছে! এখন আপনি বাকি নথিগুলো যেকোনো ক্রমে পাঠাতে পারেন।');
          }
          kind = 'CONTACT_SAVED';
        }
      }
    }

    // Never solicit an upload that admission would reject.
    if (outboxKind === 'REQUEST_PASSPORT' && app !== null) {
      if (!(ctx.sensitiveMediaEnabled ?? true)) {
        outboxKind = 'SENSITIVE_MEDIA_UNAVAILABLE';
        payload = 'Document intake is currently unavailable. Do not send documents; contact staff for assistance.';
      } else if (!(await hasValidSensitiveMediaConsent(client, { applicationId: app.id, contactId }))) {
        outboxKind = 'REQUEST_SENSITIVE_CONSENT';
        payload = sensitiveMediaConsentMessage();
      }
    }

    const accepted = await acceptInbound(client, {
      messageId: event.messageId,
      contactId,
      applicationId,
      kind: event.type,
      summary: text === '' ? `media:${event.mediaId ?? 'unknown'}` : text.slice(0, 64),
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      now: ctx.now,
      jobId: `job:${randomUUID()}`,
      jobKind,
    });
    if (!accepted) return { accepted: false, contactId, applicationId, kind: 'DUPLICATE' };

    if (jobDocumentId !== null) {
      await client.query(
        `UPDATE jobs SET document_id=$2 WHERE idempotency_key=$1`,
        [`inbound:${event.messageId}`, jobDocumentId],
      );
    }

    if (applicationId !== null) await recordInboundActivity(client, contactId, applicationId, ctx.now);
    if (outboxKind !== null && applicationId !== null) {
      await enqueueOutboxMessage(client, {
        id: `outbox:${event.messageId}`,
        idempotencyKey: `reply:${event.messageId}`,
        contactId,
        applicationId,
        messageKind: outboxKind,
        payload,
        ...(outboxButtons ? { buttons: outboxButtons } : {}),
        fieldKey: ctx.fieldKey,
        keyVersion: ctx.keyVersion,
        now: ctx.now,
      });
    }
    return { accepted: true, contactId, applicationId, kind };
  });

  if (outcome.accepted && deferred.finalConfirm !== null) {
    const fc = deferred.finalConfirm;
    await applyFinalConfirmation(pool, {
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      tokenKey: ctx.tokenKey,
      portalBaseUrl: ctx.portalBaseUrl ?? 'http://localhost:5173',
      ...(ctx.uploadTokenTtlDays !== undefined ? { uploadTokenTtlDays: ctx.uploadTokenTtlDays } : {}),
      now: ctx.now,
    }, fc);
  }
  if (outcome.accepted && deferred.status !== null) {
    const req = deferred.status;
    const summaryText = await buildLocalizedStatusSummary(pool, req.applicationId, req.locale);
    await withTransaction(pool, async (client) => {
      await enqueueOutboxMessage(client, {
        id: `outbox:${req.messageId}`,
        idempotencyKey: `reply:${req.messageId}`,
        contactId: req.contactId,
        applicationId: req.applicationId,
        messageKind: 'STATUS',
        payload: summaryText,
        fieldKey: ctx.fieldKey,
        keyVersion: ctx.keyVersion,
        now: ctx.now,
      });
    });
  }

  return outcome;
}
