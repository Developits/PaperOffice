import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Degree, Locale, VisaType } from '../domain/enums.js';
import { normalizeCountry } from '../domain/countries.js';
import { queryOne } from '../repositories/db.js';
import { rotateUploadToken } from '../repositories/portal-tokens.js';
import { enqueueOutboxMessage } from '../repositories/records.js';
import { decryptField, encryptField } from '../security/encryption.js';
import { hmacHex, hmacToken, normalizePassportNumber } from '../security/hmac.js';
import { maskPassport } from '../security/redaction.js';
import { saveField } from './contact-fields.js';
import { reserveOrMatchPassportIdentity } from './fields.js';
import { t } from './i18n.js';

export interface OnboardingV3App {
  readonly id: string;
  readonly status: string;
  readonly onboarding_step: string | null;
  readonly locale: Locale;
  readonly degree: Degree | null;
  readonly current_country: string | null;
  readonly visa_type: VisaType | null;
  readonly onboarding_pending: Record<string, string>;
}

export interface OnboardingV3Context {
  readonly waHmacKey: Buffer;
  readonly passportHmacKey: Buffer;
  readonly fieldKey: Buffer;
  readonly keyVersion: number;
  readonly tokenKey: Buffer;
  readonly portalBaseUrl: string;
  readonly uploadTokenTtlDays: number;
  readonly adminContactId: string | null;
  readonly now: string;
}

export interface OnboardingV3Result {
  readonly outboxKind: string;
  readonly payload: string;
  readonly buttons?: readonly { readonly id: string; readonly title: string }[];
  readonly targetApplicationId?: string;
}

function setPendingField(
  pending: Record<string, string>,
  key: string,
  value: string,
  fieldKey: Buffer,
  keyVersion: number,
): Record<string, string> {
  return { ...pending, [key]: encryptField(value, fieldKey, keyVersion) };
}

function getPendingField(pending: Record<string, string>, key: string, fieldKey: Buffer): string {
  const cipher = pending[key];
  if (!cipher) return '';
  try {
    return decryptField(cipher, fieldKey);
  } catch {
    return '';
  }
}

export async function handleOnboardingV3Step(
  client: PoolClient,
  app: OnboardingV3App,
  ctx: OnboardingV3Context,
  contactId: string,
  rawBody: string,
): Promise<OnboardingV3Result> {
  const trimmed = rawBody.trim();
  const upper = trimmed.toUpperCase();
  const step = app.onboarding_step ?? 'PASSPORT_NUMBER';

  if (step === 'PASSPORT_NUMBER') {
    const normalized = normalizePassportNumber(trimmed);
    if (normalized.length < 4) {
      return {
        outboxKind: 'ASK_PASSPORT_NUMBER',
        payload: t(app.locale,
          'Please send a valid Passport Number (at least 4 letters/numbers, e.g. A12345678).',
          'অনুগ্রহ করে সঠিক পাসপোর্ট নম্বর দিন (কমপক্ষে ৪ অক্ষর/সংখ্যা, যেমন A12345678)।'),
      };
    }

    const passportHmac = hmacHex(ctx.passportHmacKey, normalized);
    const existingIdentity = await queryOne<{ student_id: string }>(
      client,
      `SELECT student_id FROM passport_identities WHERE passport_lookup_hmac=$1 AND status='CURRENT'`,
      [passportHmac],
    );

    if (existingIdentity !== null) {
      const existingApp = await queryOne<{ id: string; locale: Locale; owner_id: string | null; status: string }>(
        client,
        `SELECT id, locale, owner_id, status FROM applications
         WHERE student_id=$1 AND status <> 'ARCHIVED' LIMIT 1`,
        [existingIdentity.student_id],
      );

      if (existingApp !== null) {
        const auth = await queryOne<{ authorization_state: string }>(
          client,
          `SELECT authorization_state FROM contact_applications
           WHERE contact_id=$1 AND application_id=$2`,
          [contactId, existingApp.id],
        );

        if (auth?.authorization_state === 'AUTHORIZED') {
          // Same returning student on their authorized WhatsApp number:
          // switch conversation to existing app, archive shell app, issue fresh dynamic Magic Link.
          await client.query(
            `UPDATE conversations SET selected_application_id=$2, revision=revision+1, updated_at=$3
             WHERE contact_id=$1`,
            [contactId, existingApp.id, ctx.now],
          );
          await client.query(
            `UPDATE applications SET status='ARCHIVED', updated_at=$2 WHERE id=$1`,
            [app.id, ctx.now],
          );

          const counts = await queryOne<{ missing_mandatory: string; missing_optional: string }>(
            client,
            `SELECT
               COUNT(*) FILTER (WHERE mandatory=1 AND status NOT IN ('SAVED','EXEMPT'))::text AS missing_mandatory,
               COUNT(*) FILTER (WHERE mandatory=0 AND status NOT IN ('SAVED','EXEMPT'))::text AS missing_optional
             FROM requirements WHERE application_id=$1 AND active=1`,
            [existingApp.id],
          );
          const token = await rotateUploadToken(client, {
            applicationId: existingApp.id,
            contactId,
            tokenKey: ctx.tokenKey,
            ttlDays: ctx.uploadTokenTtlDays,
            now: ctx.now,
          });
          const link = `${ctx.portalBaseUrl.replace(/\/+$/, '')}/u/${token.rawToken}`;
          const mCount = Number(counts?.missing_mandatory ?? 0);
          const oCount = Number(counts?.missing_optional ?? 0);
          return {
            outboxKind: 'PORTAL_LINK',
            targetApplicationId: existingApp.id,
            payload: t(existingApp.locale,
              `Welcome back! You have ${mCount} mandatory and ${oCount} optional documents remaining.\nUpload or update your files here:\n${link}`,
              `স্বাগতম! আপনার ${mCount}টি বাধ্যতামূলক এবং ${oCount}টি ঐচ্ছিক নথি বাকি আছে।\nএখানে নথি আপলোড বা আপডেট করুন:\n${link}`),
          };
        }

        // Different WhatsApp phone number: hold silently with zero disclosure; ask admin 1-tap approval.
        const reqId = `plink:${randomUUID()}`;
        const tokenHmac = hmacToken(ctx.tokenKey, reqId);
        const shortToken = tokenHmac.slice(0, 12);
        const expiresAt = new Date(new Date(ctx.now).getTime() + 7 * 86_400_000).toISOString();

        await client.query(
          `UPDATE applications SET status='AWAITING_PHONE_LINK', revision=revision+1, updated_at=$2 WHERE id=$1`,
          [app.id, ctx.now],
        );
        await client.query(
          `INSERT INTO phone_link_requests
             (id, existing_student_id, existing_application_id, requesting_contact_id,
              token_hmac, state, created_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7)
           ON CONFLICT (requesting_contact_id) WHERE state='PENDING' DO NOTHING`,
          [reqId, existingIdentity.student_id, existingApp.id, contactId, tokenHmac, ctx.now, expiresAt],
        );

        if (ctx.adminContactId) {
          await enqueueOutboxMessage(client, {
            id: `outbox:plink:${reqId}`,
            idempotencyKey: `plink:${reqId}`,
            contactId: ctx.adminContactId,
            applicationId: existingApp.id,
            recipientRole: 'ADMIN',
            messageKind: 'PHONE_LINK_REQUEST',
            payload: `Phone link request ${reqId}: new WhatsApp number entered existing passport ${maskPassport(normalized)} (Case ${existingApp.id}). Approve linking?`,
            buttons: [
              { id: `LINK_PHONE ${reqId} ${shortToken} APPROVE`, title: 'Approve Link' },
              { id: `LINK_PHONE ${reqId} ${shortToken} REJECT`, title: 'Reject Link' },
            ],
            fieldKey: ctx.fieldKey,
            keyVersion: ctx.keyVersion,
            now: ctx.now,
          });
        }

        return {
          outboxKind: 'PHONE_LINK_WAITING',
          payload: t(app.locale,
            'Thank you! Our team is verifying your details and will reply shortly.',
            'ধন্যবাদ! আমাদের টিম আপনার তথ্য যাচাই করছে এবং শীঘ্রই জানাবে।'),
        };
      }
    }

    // Brand-new passport number: store encrypted in onboarding_pending and ask FULL_NAME.
    const nextPending = setPendingField(app.onboarding_pending, 'passport_number', normalized, ctx.fieldKey, ctx.keyVersion);
    await client.query(
      `UPDATE applications SET onboarding_step='FULL_NAME', onboarding_pending=$2, revision=revision+1, updated_at=$3 WHERE id=$1`,
      [app.id, JSON.stringify(nextPending), ctx.now],
    );
    return {
      outboxKind: 'ASK_FULL_NAME',
      payload: 'Please send your Full Legal Name (exactly as shown on your passport).',
    };
  }

  if (step === 'FULL_NAME') {
    if (trimmed.length < 2 || trimmed.length > 200) {
      return { outboxKind: 'ASK_FULL_NAME', payload: 'Please send your Full Legal Name (2-200 characters).' };
    }
    const nextPending = setPendingField(app.onboarding_pending, 'full_name', trimmed, ctx.fieldKey, ctx.keyVersion);
    await client.query(
      `UPDATE applications SET onboarding_step='NATIONALITY', onboarding_pending=$2, revision=revision+1, updated_at=$3 WHERE id=$1`,
      [app.id, JSON.stringify(nextPending), ctx.now],
    );
    return {
      outboxKind: 'ASK_NATIONALITY',
      payload: 'What is your Nationality? (e.g., Bangladesh)',
      buttons: [
        { id: 'Bangladesh', title: 'Bangladesh' },
        { id: 'India', title: 'India' },
        { id: 'Pakistan', title: 'Pakistan' },
      ],
    };
  }

  if (step === 'NATIONALITY') {
    const country = normalizeCountry(trimmed);
    if (!country.code) {
      return {
        outboxKind: 'ASK_NATIONALITY',
        payload: 'Please reply with your Nationality country name (e.g., Bangladesh).',
      };
    }
    const nextLocale: Locale = country.code === 'BGD' ? 'bn' : 'en';
    const nextPending = setPendingField(app.onboarding_pending, 'nationality', country.code, ctx.fieldKey, ctx.keyVersion);
    await client.query(
      `UPDATE applications SET confirmed_nationality=$2, locale=$3, onboarding_step='RESIDENCE', onboarding_pending=$4, revision=revision+1, updated_at=$5 WHERE id=$1`,
      [app.id, country.code, nextLocale, JSON.stringify(nextPending), ctx.now],
    );
    return {
      outboxKind: 'ASK_RESIDENCE',
      payload: t(nextLocale,
        'Which country are you currently living in?',
        'আপনি বর্তমানে কোন দেশে বসবাস করছেন?'),
      buttons: [
        { id: 'Bangladesh', title: 'Bangladesh' },
        { id: 'Italy', title: 'Italy' },
      ],
    };
  }

  if (step === 'RESIDENCE') {
    const country = normalizeCountry(trimmed);
    if (!country.code) {
      return {
        outboxKind: 'ASK_RESIDENCE',
        payload: t(app.locale,
          'Please reply with your current country of residence (e.g., Bangladesh or Italy).',
          'অনুগ্রহ করে আপনার বর্তমান বসবাসের দেশের নাম লিখুন (যেমন: Bangladesh বা Italy)।'),
      };
    }
    await client.query(
      `UPDATE applications SET current_country=$2, onboarding_step='DEGREE', revision=revision+1, updated_at=$3 WHERE id=$1`,
      [app.id, country.code, ctx.now],
    );
    return {
      outboxKind: 'ASK_DEGREE',
      payload: t(app.locale,
        'Which degree are you applying for?',
        'আপনি কোন ডিগ্রির জন্য আবেদন করছেন?'),
      buttons: [
        { id: 'BACHELOR', title: 'Bachelor' },
        { id: 'MASTER', title: 'Master' },
      ],
    };
  }

  if (step === 'DEGREE') {
    const degree: Degree | null = upper.includes('BACHELOR') ? 'BACHELOR' : upper.includes('MASTER') ? 'MASTER' : null;
    if (!degree) {
      return {
        outboxKind: 'ASK_DEGREE',
        payload: t(app.locale, 'Please choose Bachelor or Master.', 'অনুগ্রহ করে Bachelor অথবা Master নির্বাচন করুন।'),
        buttons: [
          { id: 'BACHELOR', title: 'Bachelor' },
          { id: 'MASTER', title: 'Master' },
        ],
      };
    }
    const isItaly = app.current_country === 'ITA';
    const nextStep = isItaly ? 'VISA_V2' : 'CONTACT_EMAIL';
    await client.query(
      `UPDATE applications SET degree=$2, visa_type=CASE WHEN $3 THEN NULL ELSE 'OUTSIDE_ITALY' END, onboarding_step=$4, revision=revision+1, updated_at=$5 WHERE id=$1`,
      [app.id, degree, isItaly, nextStep, ctx.now],
    );
    if (isItaly) {
      return {
        outboxKind: 'ASK_VISA_TYPE',
        payload: t(app.locale,
          'What is your Italy residence/visa category? Reply STUDENT, FAMILY, WORK, ASYLUM, or OTHER.',
          'ইতালিতে আপনার রেসিডেন্স/ভিসার ধরন কী? STUDENT, FAMILY, WORK, ASYLUM অথবা OTHER লিখুন।'),
        buttons: [
          { id: 'STUDENT', title: 'Student' },
          { id: 'FAMILY', title: 'Family' },
          { id: 'WORK', title: 'Work' },
        ],
      };
    }
    return {
      outboxKind: 'ASK_EMAIL',
      payload: t(app.locale, 'Please send your personal Email address.', 'অনুগ্রহ করে আপনার ব্যক্তিগত ইমেইল ঠিকানা দিন।'),
    };
  }

  if (step === 'VISA_V2') {
    const visas: Record<string, VisaType> = {
      STUDENT: 'ITALY_STUDENT',
      FAMILY: 'ITALY_FAMILY',
      WORK: 'ITALY_WORK',
      ASYLUM: 'ITALY_ASYLUM',
    };
    if (upper === 'OTHER') {
      await client.query(
        `UPDATE applications SET paused=1, paused_reason='UNSPECIFIED_VISA', visa_type='UNSPECIFIED', revision=revision+1, updated_at=$2 WHERE id=$1`,
        [app.id, ctx.now],
      );
      return {
        outboxKind: 'STAFF_REVIEW',
        payload: t(app.locale, 'Staff will review your residence category.', 'আপনার বসবাসের ধরন কর্মীরা পর্যালোচনা করবেন।'),
      };
    }
    const visa = visas[upper];
    if (!visa) {
      return {
        outboxKind: 'ASK_VISA_TYPE',
        payload: t(app.locale, 'Reply STUDENT, FAMILY, WORK, ASYLUM, or OTHER.', 'STUDENT, FAMILY, WORK, ASYLUM অথবা OTHER লিখুন।'),
      };
    }
    const needsParents = visa === 'ITALY_STUDENT' || visa === 'ITALY_FAMILY';
    const nextStep = needsParents ? 'PARENTS' : 'CONTACT_EMAIL';
    await client.query(
      `UPDATE applications SET visa_type=$2, onboarding_step=$3, revision=revision+1, updated_at=$4 WHERE id=$1`,
      [app.id, visa, nextStep, ctx.now],
    );
    if (needsParents) {
      return {
        outboxKind: 'ASK_PARENTS',
        payload: t(app.locale,
          'Which parents hold an Italian residence permit? Reply BOTH, FATHER, MOTHER, or NEITHER.',
          'কোন অভিভাবকের ইতালিয়ান রেসিডেন্স পারমিট আছে? BOTH, FATHER, MOTHER অথবা NEITHER লিখুন।'),
        buttons: [
          { id: 'BOTH', title: 'Both' },
          { id: 'FATHER', title: 'Father' },
          { id: 'MOTHER', title: 'Mother' },
        ],
      };
    }
    return {
      outboxKind: 'ASK_EMAIL',
      payload: t(app.locale, 'Please send your personal Email address.', 'অনুগ্রহ করে আপনার ব্যক্তিগত ইমেইল ঠিকানা দিন।'),
    };
  }

  if (step === 'PARENTS') {
    const cleaned = upper.replace(/^PARENTS\s+/, '');
    if (!['BOTH', 'FATHER', 'MOTHER', 'NEITHER'].includes(cleaned)) {
      return {
        outboxKind: 'ASK_PARENTS',
        payload: t(app.locale, 'Reply BOTH, FATHER, MOTHER, or NEITHER.', 'BOTH, FATHER, MOTHER অথবা NEITHER লিখুন।'),
      };
    }
    await client.query(
      `UPDATE applications SET parents_permits=$2, onboarding_step='CONTACT_EMAIL', revision=revision+1, updated_at=$3 WHERE id=$1`,
      [app.id, cleaned, ctx.now],
    );
    return {
      outboxKind: 'ASK_EMAIL',
      payload: t(app.locale, 'Please send your personal Email address.', 'অনুগ্রহ করে আপনার ব্যক্তিগত ইমেইল ঠিকানা দিন।'),
    };
  }

  if (step === 'CONTACT_EMAIL') {
    const val = trimmed.replace(/^EMAIL\s+/i, '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
      return {
        outboxKind: 'ASK_EMAIL',
        payload: t(app.locale, 'Please send a valid Email address (e.g. name@example.com).', 'অনুগ্রহ করে একটি সঠিক ইমেইল ঠিকানা দিন (যেমন: name@example.com)।'),
      };
    }
    await saveField(client, { applicationId: app.id, fieldKey: 'email', value: val, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await client.query(`UPDATE applications SET onboarding_step='CONTACT_MOBILE', revision=revision+1, updated_at=$2 WHERE id=$1`, [app.id, ctx.now]);
    return {
      outboxKind: 'ASK_MOBILE',
      payload: t(app.locale, 'Please send your Mobile number.', 'অনুগ্রহ করে আপনার মোবাইল নম্বর দিন।'),
    };
  }

  if (step === 'CONTACT_MOBILE') {
    const val = trimmed.replace(/^(?:MOBILE|PHONE)\s+/i, '').trim();
    if (!/^\+?[\d ()-]{6,30}$/.test(val)) {
      return {
        outboxKind: 'ASK_MOBILE',
        payload: t(app.locale, 'Please send a valid Mobile number.', 'অনুগ্রহ করে একটি সঠিক মোবাইল নম্বর দিন।'),
      };
    }
    await saveField(client, { applicationId: app.id, fieldKey: 'mobile_number', value: val, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await client.query(`UPDATE applications SET onboarding_step='CONTACT_ADDRESS', revision=revision+1, updated_at=$2 WHERE id=$1`, [app.id, ctx.now]);
    return {
      outboxKind: 'ASK_ADDRESS',
      payload: t(app.locale, 'Please send your Present Address.', 'অনুগ্রহ করে আপনার বর্তমান ঠিকানা দিন।'),
    };
  }

  if (step === 'CONTACT_ADDRESS') {
    const val = trimmed.replace(/^(?:ADDRESS|PRESENT_ADDRESS)\s+/i, '').trim();
    if (val.length < 3 || val.length > 500) {
      return {
        outboxKind: 'ASK_ADDRESS',
        payload: t(app.locale, 'Please send your Present Address.', 'অনুগ্রহ করে আপনার বর্তমান ঠিকানা দিন।'),
      };
    }
    await saveField(client, { applicationId: app.id, fieldKey: 'present_address', value: val, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await client.query(`UPDATE applications SET onboarding_step='PROGRAM', revision=revision+1, updated_at=$2 WHERE id=$1`, [app.id, ctx.now]);
    return {
      outboxKind: 'ASK_PROGRAM',
      payload: t(app.locale,
        'What is your desired Program? (Separate multiple choices with semicolons, or tap Not decided)',
        'আপনার পছন্দের প্রোগ্রাম কী? (একাধিক হলে সেমিকোলন দিয়ে লিখুন, অথবা Not decided চাপুন)'),
      buttons: [{ id: 'Not decided', title: 'Not decided' }],
    };
  }

  if (step === 'PROGRAM') {
    const val = trimmed.replace(/^PROGRAM\s+/i, '').trim();
    await saveField(client, { applicationId: app.id, fieldKey: 'desired_program', value: val, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await client.query(`UPDATE applications SET onboarding_step='UNIVERSITY', revision=revision+1, updated_at=$2 WHERE id=$1`, [app.id, ctx.now]);
    return {
      outboxKind: 'ASK_UNIVERSITY',
      payload: t(app.locale,
        'What is your desired University? (Separate multiple with semicolons, or tap Not decided)',
        'আপনার পছন্দের বিশ্ববিদ্যালয় কী? (একাধিক হলে সেমিকোলন দিয়ে লিখুন, অথবা Not decided চাপুন)'),
      buttons: [{ id: 'Not decided', title: 'Not decided' }],
    };
  }

  if (step === 'UNIVERSITY') {
    const val = trimmed.replace(/^UNIVERSITY\s+/i, '').trim();
    await saveField(client, { applicationId: app.id, fieldKey: 'desired_university', value: val, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await client.query(`UPDATE applications SET onboarding_step='CITY', revision=revision+1, updated_at=$2 WHERE id=$1`, [app.id, ctx.now]);
    return {
      outboxKind: 'ASK_CITY',
      payload: t(app.locale,
        'What is your desired City? (Separate multiple with semicolons, or tap Not decided)',
        'আপনার পছন্দের শহর কী? (একাধিক হলে সেমিকোলন দিয়ে লিখুন, অথবা Not decided চাপুন)'),
      buttons: [{ id: 'Not decided', title: 'Not decided' }],
    };
  }

  if (step === 'CITY') {
    const val = trimmed.replace(/^CITY\s+/i, '').trim();
    await saveField(client, { applicationId: app.id, fieldKey: 'desired_city', value: val, fieldKeyBytes: ctx.fieldKey, now: ctx.now });

    const passportNumber = getPendingField(app.onboarding_pending, 'passport_number', ctx.fieldKey);
    const fullName = getPendingField(app.onboarding_pending, 'full_name', ctx.fieldKey);
    const nationality = getPendingField(app.onboarding_pending, 'nationality', ctx.fieldKey) || 'UNK';

    await saveField(client, { applicationId: app.id, fieldKey: 'full_name', value: fullName, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await saveField(client, { applicationId: app.id, fieldKey: 'passport_number', value: passportNumber, fieldKeyBytes: ctx.fieldKey, now: ctx.now });
    await saveField(client, { applicationId: app.id, fieldKey: 'nationality', value: nationality, fieldKeyBytes: ctx.fieldKey, now: ctx.now });

    const reserved = await reserveOrMatchPassportIdentity(client, {
      applicationId: app.id,
      passportNumber,
      issuingCountry: nationality,
      fullName,
      passportHmacKey: ctx.passportHmacKey,
      fieldKey: ctx.fieldKey,
      keyVersion: ctx.keyVersion,
      now: ctx.now,
    });

    if (reserved.status === 'DUPLICATE_STAFF_REVIEW') {
      return {
        outboxKind: 'OWNER_GATE_WAITING',
        payload: t(app.locale,
          'Thank you! All your answers are saved. Our team is reviewing your details and will reply shortly.',
          'ধন্যবাদ! আপনার সব উত্তর সংরক্ষিত হয়েছে। আমাদের টিম তথ্য যাচাই করছে এবং শীঘ্রই জানাবে।'),
      };
    }

    const requestId = `ownerreq:${randomUUID()}`;
    const approvalToken = hmacToken(ctx.tokenKey, `${requestId}:1`);
    const expiresAt = new Date(new Date(ctx.now).getTime() + 7 * 86_400_000).toISOString();

    await client.query(
      `UPDATE applications
       SET status='AWAITING_OWNER_APPROVAL', onboarding_step='READY', onboarding_pending='{}'::jsonb,
           student_id=$3, revision=revision+1, updated_at=$2
       WHERE id=$1`,
      [app.id, ctx.now, reserved.studentId],
    );
    await client.query(
      `INSERT INTO owner_assignment_requests
         (id, application_id, passport_document_id, passport_revision, token_hmac, state, created_at, expires_at)
       VALUES ($1, $2, NULL, 1, $3, 'PENDING', $4, $5)`,
      [requestId, app.id, approvalToken, ctx.now, expiresAt],
    );

    if (ctx.adminContactId) {
      await enqueueOutboxMessage(client, {
        id: `outbox:owner-req:${requestId}`,
        idempotencyKey: `owner-req:${requestId}`,
        contactId: ctx.adminContactId,
        applicationId: app.id,
        recipientRole: 'ADMIN',
        messageKind: 'OWNER_ASSIGNMENT',
        payload: `New student ${requestId} — ${fullName} (${nationality}); ${app.current_country ?? 'UNK'}; ${app.degree ?? 'UNK'}; Passport ${maskPassport(passportNumber)}. Choose owner:`,
        buttons: [
          { id: `APPROVE ${requestId} ${approvalToken} Mukter`, title: 'Assign Mukter' },
          { id: `APPROVE ${requestId} ${approvalToken} Own`, title: 'Assign Own' },
        ],
        fieldKey: ctx.fieldKey,
        keyVersion: ctx.keyVersion,
        now: ctx.now,
      });
    }

    return {
      outboxKind: 'OWNER_GATE_WAITING',
      payload: t(app.locale,
        'Thank you! All your answers are saved. Our team is setting up your personal document upload link and will send it shortly.',
        'ধন্যবাদ! আপনার সব উত্তর সংরক্ষিত হয়েছে। আমাদের টিম আপনার ব্যক্তিগত নথি আপলোড লিংক তৈরি করছে এবং শীঘ্রই পাঠাবে।'),
    };
  }

  return {
    outboxKind: 'STATUS',
    payload: t(app.locale, 'Please reply with your answer to continue.', 'চালিয়ে যেতে আপনার উত্তর দিন।'),
  };
}
