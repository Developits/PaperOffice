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
  PASSPORT: ['passport', 'mrz', 'p<b', 'passaporto', 'পাসপোর্ট'],
  HSC_CERT: ['hsc certificate', 'higher secondary certificate', 'উচ্চ মাধ্যমিক সনদ'],
  HSC_TRANSCRIPT: ['hsc transcript', 'higher secondary transcript', 'উচ্চ মাধ্যমিক নম্বরপত্র'],
  SSC_CERT: ['ssc certificate', 'secondary school certificate', 'মাধ্যমিক সনদ'],
  SSC_TRANSCRIPT: ['ssc transcript', 'secondary school transcript', 'মাধ্যমিক নম্বরপত্র'],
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
  BACHELOR_SYLLABUS: ['bachelor syllabus', 'course syllabus', 'degree syllabus'],
  APPLICANT_TRC: ['applicant trc', 'residence permit', 'permesso di soggiorno'],
  APPLICANT_VISA: ['applicant visa', 'visa', 'tipo di visto'],
  PARENTS_TRC: ['parents trc', 'parent trc'],
  HOUSE_CONTRACT: ['house contract', 'rental contract', 'contratto di affitto', 'contratto di locazione'],
  ASYLUM_APPLICATION: ['asylum application', 'asylum proof', 'richiesta asilo'],
};

export function classifyDocument(input: ClassificationInput): ClassificationResult {
  const text = input.ocrText.toLowerCase();
  const matchedEntries = input.activeCategories
    .map((category) => ({
      category,
      keywords: (KEYWORDS[category] ?? [])
        .map((k) => k.toLowerCase())
        .filter((keyword) => text.includes(keyword)),
    }))
    .filter((entry) => entry.keywords.length > 0);

  // Drop a category whose matched keywords are all strict substrings of another
  // matched category's keyword (e.g. Bengali SSC "মাধ্যমিক সনদ" inside HSC "উচ্চ মাধ্যমিক সনদ").
  const allMatchedKeywords = matchedEntries.flatMap((entry) => entry.keywords);
  const matches = matchedEntries
    .filter((entry) => entry.keywords.some((kw) =>
      !allMatchedKeywords.some((other) => other.length > kw.length && other.includes(kw))))
    .map((entry) => entry.category);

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
