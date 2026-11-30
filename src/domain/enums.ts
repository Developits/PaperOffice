export const DEGREES = ['BACHELOR', 'MASTER'] as const;
export type Degree = (typeof DEGREES)[number];

export const VISA_TYPES = ['ITALY_FAMILY', 'ITALY_STUDENT', 'ITALY_WORK', 'ITALY_ASYLUM', 'OUTSIDE_ITALY', 'UNSPECIFIED'] as const;
export type VisaType = (typeof VISA_TYPES)[number];

export const LOCALES = ['en', 'bn'] as const;
export type Locale = (typeof LOCALES)[number];

export const APPLICATION_STATUSES = [
  'ONBOARDING',
  'AWAITING_PASSPORT',
  'PASSPORT_PENDING',
  'AWAITING_OWNER_APPROVAL',
  'PASSPORT_SYNCING',
  'COLLECTING',
  'COMPLETE',
  'PASSPORT_RECOVERY',
  'ARCHIVED',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const DOCUMENT_STATES = [
  'RECEIVED', 'STAGED', 'VALIDATED', 'EXTRACTING', 'AWAITING_CONFIRMATION',
  'CONFIRMED', 'SYNCING', 'SAVED', 'POLICY_BLOCKED', 'QUARANTINED',
  'NEEDS_REUPLOAD', 'NEEDS_CLASSIFICATION', 'STAFF_REVIEW', 'RETRYABLE_ERROR',
  'SUPERSEDED', 'DEFERRED', 'EXPIRED',
] as const;
export type DocumentState = (typeof DOCUMENT_STATES)[number];

export const CATEGORIES = [
  'PASSPORT', 'HSC_CERT', 'HSC_TRANSCRIPT', 'SSC_CERT', 'SSC_TRANSCRIPT',
  'FATHER_NID', 'MOTHER_NID', 'OWN_PICTURE', 'CV', 'IELTS_LANGUAGE', 'MOI',
  'RECOMMENDATION', 'AWARDS', 'JOB_EXPERIENCE', 'HSC_APOSTILLE', 'SSC_APOSTILLE',
  'BACHELOR_TRANSCRIPT', 'BACHELOR_CERT', 'BACHELOR_APOSTILLE', 'APPLICANT_TRC',
  'APPLICANT_VISA', 'PARENTS_TRC', 'HOUSE_CONTRACT', 'ASYLUM_APPLICATION', 'BACHELOR_SYLLABUS', 'SPONSOR_DOCUMENTS',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const PART_CODES = ['SINGLE', 'FRONT', 'BACK', 'FATHER', 'MOTHER'] as const;
export type PartCode = (typeof PART_CODES)[number];

export const REQUIREMENT_STATUSES = ['MISSING', 'PARTIAL', 'PENDING', 'SAVED', 'EXEMPT'] as const;
export type RequirementStatus = (typeof REQUIREMENT_STATUSES)[number];
