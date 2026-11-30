import { documentLabel } from '../domain/sheet-mapping.js';
import type { Locale } from '../domain/enums.js';
import type { Progress } from './progress.js';

export function t(locale: Locale, en: string, bn: string): string {
  return locale === 'bn' ? bn : en;
}

export function privacyNoticeMessage(): string {
  return [
    'Welcome to the Student Admissions Document Assistant.',
    'We collect and process your admissions documents and contact details to prepare your university application.',
    'Reply PRIVACY_ACK to acknowledge and begin. You can reply STOP at any time to opt out of reminders.',
  ].join('\n');
}

export function sensitiveMediaConsentMessage(locale: Locale = 'en'): string {
  return t(locale,
    'Before sending sensitive documents, reply CONSENT_SENSITIVE to explicitly consent to collecting and processing your sensitive admissions documents (including passport) for your application. Reply STOP anytime to withdraw sensitive-media consent and stop reminders. Withdrawal blocks future intake and queued processing; already-running work may finish, and it does not delete already saved records. Do not send documents until consent is confirmed.',
    'সংবেদনশীল নথি পাঠানোর আগে, আপনার আবেদনের জন্য পাসপোর্টসহ সংবেদনশীল ভর্তি নথি সংগ্রহ ও প্রক্রিয়াকরণে স্পষ্ট সম্মতি দিতে CONSENT_SENSITIVE লিখুন। সম্মতি প্রত্যাহার ও রিমাইন্ডার বন্ধ করতে যেকোনো সময় STOP লিখুন। প্রত্যাহার ভবিষ্যৎ সংগ্রহ ও অপেক্ষমাণ প্রক্রিয়াকরণ বন্ধ করে; ইতিমধ্যে চলমান কাজ শেষ হতে পারে এবং সংরক্ষিত তথ্য মুছে যায় না। সম্মতি নিশ্চিত না হওয়া পর্যন্ত নথি পাঠাবেন না।');
}

export function askDegreeMessage(): string {
  return 'Which degree are you applying for? Reply BACHELOR or MASTER.';
}

export function askInsideItalyMessage(): string {
  return 'Are you currently living inside Italy? Reply YES or NO.';
}

export function askCountryMessage(locale: Locale = 'en'): string {
  return t(locale, 'Which country are you currently living in? (e.g., BGD, DEU, GBR, Bangladesh)', 'আপনি বর্তমানে কোন দেশে বসবাস করছেন? (যেমন BGD, ITA, Bangladesh)');
}

export function askVisaTypeMessage(insideItaly: boolean, locale: Locale = 'en'): string {
  if (insideItaly) {
    return t(locale, 'What is your current residence/visa category in Italy? Reply STUDENT, FAMILY, WORK or ASYLUM (or OTHER for staff review).', 'ইতালিতে আপনার বর্তমান ভিসা/বসবাসের ধরন কী? STUDENT, FAMILY, WORK অথবা ASYLUM লিখুন (অন্য ধরন হলে OTHER)।');
  }
  return 'Confirmed outside Italy. Generating your document checklist now.';
}

export function requestPassportMessage(mandatoryTotal: number, optionalTotal: number): string {
  return [
    `Your checklist is ready: ${mandatoryTotal} mandatory documents and ${optionalTotal} optional documents.`,
    'Please send your PASSPORT bio page first (clear photo or PDF).',
    'Other documents sent now will be saved securely for after passport confirmation.',
  ].join('\n');
}

export function formatReviewPreview(
  locale: Locale,
  documentType: string,
  code: string,
  preview: Readonly<Record<string, unknown>>,
  warnings: readonly string[] = [],
): string {
  documentType = documentLabel(documentType);
  const lines = Object.entries(preview)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `- ${key}: ${value === null || value === '' ? '(missing)' : String(value)}`);
  const warnBlock = warnings.length > 0 ? `\nWarnings: ${warnings.join(', ')}` : '';
  if (locale === 'bn') {
    return [
      `নথি যাচাই (${documentType}):`,
      ...lines,
      warnBlock,
      `সঠিক হলে লিখুন: CONFIRM ${code}`,
      `সংশোধন করতে লিখুন: EDIT ${code} field=value`,
      `পরে করতে লিখুন: LATER`,
    ].filter(Boolean).join('\n');
  }
  return [
    `Review extracted data (${documentType}):`,
    ...lines,
    warnBlock,
    `To confirm, reply: CONFIRM ${code}`,
    `To edit, reply: EDIT ${code} field=value`,
    `To review later, reply: LATER`,
  ].filter(Boolean).join('\n');
}

export function askContactFieldMessage(locale: Locale, field: 'mobile_number' | 'email' | 'present_address'): string {
  if (field === 'mobile_number') {
    return t(
      locale,
      'Your passport has been approved and saved. Please reply with your preferred mobile number (e.g., MOBILE +8801700000000).',
      'আপনার পাসপোর্ট অনুমোদিত ও সংরক্ষিত হয়েছে। অনুগ্রহ করে আপনার মোবাইল নম্বর দিন (যেমন: MOBILE +8801700000000)।',
    );
  }
  if (field === 'email') {
    return t(
      locale,
      'Thank you. Please reply with your personal email address (e.g., EMAIL student@example.com).',
      'ধন্যবাদ। অনুগ্রহ করে আপনার ইমেইল ঠিকানা দিন (যেমন: EMAIL student@example.com)।',
    );
  }
  return t(
    locale,
    'Thank you. Please reply with your current present address (e.g., ADDRESS House 10, Dhaka).',
    'ধন্যবাদ। অনুগ্রহ করে আপনার বর্তমান ঠিকানা দিন (যেমন: ADDRESS হাউস ১০, ঢাকা)।',
  );
}

export function formatProgressSummary(
  locale: Locale,
  progress: Progress,
  details: {
    readonly missingMandatory: readonly string[];
    readonly partialCategories: readonly string[];
    readonly missingOptional: readonly string[];
    readonly deferredCount: number;
    readonly missingContacts: readonly string[];
  },
): string {
  const header = t(
    locale,
    `Progress: ${progress.mandatorySaved}/${progress.mandatoryTotal} mandatory saved, ${progress.optionalSaved}/${progress.optionalTotal} optional saved.`,
    `অগ্রগতি: ${progress.mandatorySaved}/${progress.mandatoryTotal} বাধ্যতামূলক সংরক্ষিত, ${progress.optionalSaved}/${progress.optionalTotal} ঐচ্ছিক সংরক্ষিত।`,
  );
  const parts: string[] = [header];
  if (details.missingContacts.length > 0) {
    parts.push(t(
      locale,
      `Missing contact details: ${details.missingContacts.join(', ')}`,
      `বাকি যোগাযোগের তথ্য: ${details.missingContacts.join(', ')}`,
    ));
  }
  if (details.missingMandatory.length > 0) {
    parts.push(t(
      locale,
      `Missing mandatory: ${details.missingMandatory.map(documentLabel).join(', ')}`,
      `বাকি বাধ্যতামূলক নথি: ${details.missingMandatory.map(documentLabel).join(', ')}`,
    ));
  }
  if (details.partialCategories.length > 0) {
    parts.push(t(
      locale,
      `Partially uploaded (missing parts): ${details.partialCategories.map(documentLabel).join(', ')}`,
      `আংশিক জমা (বাকি অংশ প্রয়োজন): ${details.partialCategories.map(documentLabel).join(', ')}`,
    ));
  }
  if (progress.pending > 0 || details.deferredCount > 0) {
    parts.push(t(
      locale,
      `Pending review/sync: ${progress.pending} | Deferred: ${details.deferredCount}`,
      `যাচাই/সিঙ্ক অপেক্ষমাণ: ${progress.pending} | স্থগিত: ${details.deferredCount}`,
    ));
  }
  if (details.missingOptional.length > 0) {
    parts.push(t(
      locale,
      `Optional remaining: ${details.missingOptional.map(documentLabel).join(', ')}`,
      `ঐচ্ছিক নথি বাকি: ${details.missingOptional.map(documentLabel).join(', ')}`,
    ));
  }
  return parts.join('\n');
}

export function completionMessage(locale: Locale): string {
  return t(
    locale,
    'All mandatory documents and contact details are verified and saved! Your application checklist is COMPLETE. You may still send optional documents anytime.',
    'আপনার সব বাধ্যতামূলক নথি ও যোগাযোগের তথ্য যাচাই ও সংরক্ষিত হয়েছে! আপনার আবেদন তালিকা সম্পূর্ণ হয়েছে। আপনি চাইলে এখনো ঐচ্ছিক নথি পাঠাতে পারেন।',
  );
}

export function helpMessage(locale: Locale): string {
  return t(
    locale,
    'Commands: STATUS, MISSING, CONTINUE, LATER, STOP, REMINDERS ON. Send documents one by one or in a batch as PDF/JPEG/PNG.',
    'কমান্ড: STATUS, MISSING, CONTINUE, LATER, STOP, REMINDERS ON। নথি এক এক করে বা একসাথে PDF/JPEG/PNG হিসেবে পাঠান।',
  );
}

export function formatAdminAssignmentMessage(input: {
  readonly requestId: string;
  readonly token: string;
  readonly fullName: string;
  readonly nationality: string;
  readonly degree: string;
  readonly country: string;
  readonly visaType: string;
  readonly passportMasked: string;
}): string {
  return [
    `New student ${input.requestId} — ${input.fullName}; ${input.nationality}; ${input.degree}; ${input.country}; ${input.visaType}; Passport ${input.passportMasked}.`,
    `Choose owner: APPROVE ${input.requestId} ${input.token} Mukter  OR  APPROVE ${input.requestId} ${input.token} Own`,
  ].join('\n');
}
