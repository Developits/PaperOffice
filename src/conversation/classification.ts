import type { Category } from '../domain/enums.js';

export interface ClassificationInput {
  readonly ocrText: string;
  readonly activeCategories: readonly Category[];
  readonly filename?: string;
}

export interface ClassificationResult {
  readonly category: Category | 'UNKNOWN';
  readonly confidence: number;
  readonly needsStudentSelection: boolean;
  readonly reasons: readonly string[];
}

const KEYWORDS: Partial<Record<Category, readonly string[]>> = {
  PASSPORT: ['passport', 'mrz', 'p<b'],
  HSC_CERT: ['hsc certificate', 'higher secondary certificate'],
  HSC_TRANSCRIPT: ['hsc transcript', 'higher secondary transcript'],
  SSC_CERT: ['ssc certificate', 'secondary school certificate'],
  SSC_TRANSCRIPT: ['ssc transcript', 'secondary school transcript'],
  FATHER_NID: ['father nid', 'father’s nid', "father's nid"],
  MOTHER_NID: ['mother nid', 'mother’s nid', "mother's nid"],
  OWN_PICTURE: ['photograph', 'own picture'],
  CV: ['curriculum vitae', 'résumé', 'resume', ' cv '],
  IELTS_LANGUAGE: ['ielts', 'language test'],
  MOI: ['medium of instruction'],
  RECOMMENDATION: ['recommendation letter', 'letter of recommendation'],
  AWARDS: ['award certificate', 'awards'],
  JOB_EXPERIENCE: ['job experience', 'employment certificate'],
  HSC_APOSTILLE: ['hsc apostille'],
  SSC_APOSTILLE: ['ssc apostille'],
  BACHELOR_CERT: ['bachelor certificate', 'bachelor’s certificate', "bachelor's certificate"],
  BACHELOR_TRANSCRIPT: ['bachelor transcript'],
  BACHELOR_APOSTILLE: ['bachelor apostille'],
  APPLICANT_TRC: ['applicant trc', 'residence permit'],
  APPLICANT_VISA: ['applicant visa', 'visa'],
  PARENTS_TRC: ['parents trc', 'parent trc'],
  HOUSE_CONTRACT: ['house contract', 'rental contract'],
  ASYLUM_APPLICATION: ['asylum application', 'asylum proof'],
};

export function classifyDocument(input: ClassificationInput): ClassificationResult {
  const text = input.ocrText.toLowerCase();
  const matches = input.activeCategories.filter((category) =>
    (KEYWORDS[category] ?? []).some((keyword) => text.includes(keyword.toLowerCase())),
  );

  // A filename alone is never sufficient to classify or count a document.
  if (matches.length !== 1) {
    return {
      category: 'UNKNOWN',
      confidence: 0,
      needsStudentSelection: true,
      reasons: matches.length === 0 ? ['NO_TEXT_MATCH'] : ['AMBIGUOUS_TEXT_MATCH'],
    };
  }
  return {
    category: matches[0]!,
    confidence: 0.9,
    needsStudentSelection: false,
    reasons: ['SINGLE_TEXT_MATCH'],
  };
}
