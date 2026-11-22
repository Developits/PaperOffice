import type { Category, Degree, PartCode, VisaType } from './enums.js';

export interface ChecklistInput {
  readonly degree: Degree | null;
  readonly visaType: VisaType | null;
}

export interface RequirementRule {
  readonly category: Category;
  readonly mandatory: boolean;
  readonly requiredParts: readonly PartCode[];
  readonly checklistRevision: number;
}

export type ChecklistResult =
  | { readonly status: 'READY'; readonly rules: readonly RequirementRule[]; readonly revision: number }
  | { readonly status: 'STAFF_REVIEW'; readonly reason: 'UNRESOLVED_FILTERS' };

export interface RequirementCounts {
  readonly total: number;
  readonly mandatory: number;
  readonly optional: number;
}

const COMMON_MANDATORY: readonly Category[] = [
  'PASSPORT', 'HSC_CERT', 'HSC_TRANSCRIPT', 'SSC_CERT', 'SSC_TRANSCRIPT',
  'FATHER_NID', 'MOTHER_NID', 'OWN_PICTURE', 'CV',
];

const COMMON_OPTIONAL: readonly Category[] = [
  'IELTS_LANGUAGE', 'MOI', 'RECOMMENDATION', 'AWARDS', 'JOB_EXPERIENCE',
];

const BY_DEGREE: Readonly<Record<Degree, readonly Category[]>> = {
  BACHELOR: ['HSC_APOSTILLE', 'SSC_APOSTILLE'],
  MASTER: ['BACHELOR_TRANSCRIPT', 'BACHELOR_CERT', 'BACHELOR_APOSTILLE'],
};

const BY_VISA: Readonly<Record<Exclude<VisaType, 'UNSPECIFIED'>, readonly Category[]>> = {
  ITALY_FAMILY: ['APPLICANT_TRC', 'APPLICANT_VISA', 'PARENTS_TRC', 'HOUSE_CONTRACT'],
  ITALY_ASYLUM: ['APPLICANT_TRC', 'APPLICANT_VISA', 'ASYLUM_APPLICATION'],
  OUTSIDE_ITALY: ['APPLICANT_TRC', 'APPLICANT_VISA'],
};

const PARTS_BY_CATEGORY: Partial<Record<Category, readonly PartCode[]>> = {
  FATHER_NID: ['FRONT', 'BACK'],
  MOTHER_NID: ['FRONT', 'BACK'],
  PARENTS_TRC: ['FATHER', 'MOTHER'],
};

export function requiredPartsFor(category: Category): readonly PartCode[] {
  return PARTS_BY_CATEGORY[category] ?? ['SINGLE'];
}

export function buildChecklist(input: ChecklistInput, revision = 1): ChecklistResult {
  if (input.degree === null || input.visaType === null || input.visaType === 'UNSPECIFIED') {
    return { status: 'STAFF_REVIEW', reason: 'UNRESOLVED_FILTERS' };
  }

  const mandatory = new Set<Category>([
    ...COMMON_MANDATORY,
    ...BY_DEGREE[input.degree],
    ...BY_VISA[input.visaType],
  ]);

  const categories = [...mandatory, ...COMMON_OPTIONAL];
  const rules: RequirementRule[] = categories.map((category) => ({
    category,
    mandatory: mandatory.has(category),
    requiredParts: requiredPartsFor(category),
    checklistRevision: revision,
  }));

  return { status: 'READY', rules, revision };
}

export function countRequirements(rules: readonly RequirementRule[]): RequirementCounts {
  return {
    total: rules.length,
    mandatory: rules.filter((rule) => rule.mandatory).length,
    optional: rules.filter((rule) => !rule.mandatory).length,
  };
}
