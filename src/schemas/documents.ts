import type { ExtractionEnvelope, ExtractedField } from './extraction.js';

export interface DocumentFieldRule {
  readonly key: string;
  readonly type: 'string' | 'number' | 'date' | 'iso3' | 'boolean_text';
  readonly description: string;
}

export interface DocumentSchemaSpec {
  readonly category: string;
  readonly fileOnly: boolean;
  readonly fields: readonly DocumentFieldRule[];
  readonly dataMinimizationNote: string;
}

const PASSPORT_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'given_names', type: 'string', description: 'Given names as shown on passport bio page' },
  { key: 'surname', type: 'string', description: 'Surname / family name as shown on passport bio page' },
  { key: 'full_name', type: 'string', description: 'Complete full name as shown on passport bio page' },
  { key: 'passport_number', type: 'string', description: 'Passport number preserving leading zeros' },
  { key: 'issuing_country', type: 'iso3', description: '3-letter ISO issuing country code (e.g. BGD, ITA)' },
  { key: 'nationality', type: 'iso3', description: '3-letter ISO nationality code; do not guess from issuing country alone' },
  { key: 'date_of_birth', type: 'date', description: 'Date of birth in ISO YYYY-MM-DD' },
  { key: 'place_of_birth', type: 'string', description: 'Place of birth as printed' },
  { key: 'permanent_address', type: 'string', description: 'Permanent address if printed, otherwise null' },
  { key: 'passport_issue_date', type: 'date', description: 'Date of issue in ISO YYYY-MM-DD' },
  { key: 'passport_expiry_date', type: 'date', description: 'Date of expiry in ISO YYYY-MM-DD' },
  { key: 'mrz_line2', type: 'string', description: 'Machine Readable Zone second line verbatim if legible' },
];

function academicFields(prefix: 'ssc' | 'hsc'): readonly DocumentFieldRule[] {
  return [
    { key: `${prefix}_institution`, type: 'string', description: `${prefix.toUpperCase()} board or institution name` },
    { key: `${prefix}_gpa`, type: 'number', description: `${prefix.toUpperCase()} GPA numeric value on original scale` },
    { key: `${prefix}_grading_scale`, type: 'string', description: 'Original grading scale (e.g. 5.00, 4.00, 100)' },
    { key: `${prefix}_passing_year`, type: 'number', description: '4-digit passing year' },
    { key: `source_${prefix}`, type: 'string', description: 'Certificate or Transcript' },
  ];
}

const BACHELOR_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'bachelor_university', type: 'string', description: 'University or degree-awarding institution' },
  { key: 'bachelor_subject', type: 'string', description: 'Degree title / major subject' },
  { key: 'bachelor_gpa', type: 'number', description: 'GPA or CGPA on original scale' },
  { key: 'bachelor_grading_scale', type: 'string', description: 'Original grading scale (e.g. 4.00, 110)' },
  { key: 'bachelor_passing_year', type: 'number', description: '4-digit passing/graduation year' },
  { key: 'source_bachelor', type: 'string', description: 'Certificate or Transcript' },
];

const IELTS_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'language_test_type', type: 'string', description: 'Exact exam name (IELTS, TOEFL, Duolingo, PTE, etc.)' },
  { key: 'overall_score', type: 'number', description: 'Overall numeric score' },
  { key: 'listening_score', type: 'number', description: 'Listening sub-score if applicable' },
  { key: 'reading_score', type: 'number', description: 'Reading sub-score if applicable' },
  { key: 'writing_score', type: 'number', description: 'Writing sub-score if applicable' },
  { key: 'speaking_score', type: 'number', description: 'Speaking sub-score if applicable' },
  { key: 'test_date', type: 'date', description: 'Test date in ISO YYYY-MM-DD' },
];

const MOI_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'moi_institution', type: 'string', description: 'Issuing institution' },
  { key: 'moi_language', type: 'string', description: 'Medium of instruction language' },
  { key: 'moi_date', type: 'date', description: 'Issue date in ISO YYYY-MM-DD if present' },
];

const APPLICANT_TRC_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'applicant_trc_type', type: 'string', description: 'Permit / residence card type' },
  { key: 'trc_issuing_country', type: 'iso3', description: '3-letter ISO issuing country code' },
  { key: 'trc_expiry_date', type: 'date', description: 'Validity expiry date in ISO YYYY-MM-DD' },
];

const APPLICANT_VISA_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'applicant_visa_type', type: 'string', description: 'Visa type / category' },
  { key: 'issuing_country', type: 'iso3', description: '3-letter ISO issuing country code' },
  { key: 'visa_expiry_date', type: 'date', description: 'Validity expiry date in ISO YYYY-MM-DD' },
];

const NID_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'document_type', type: 'string', description: 'Confirmed NID type and side (FRONT or BACK)' },
  { key: 'relationship', type: 'string', description: 'Father or Mother' },
  { key: 'nid_side', type: 'string', description: 'FRONT or BACK' },
];

const PARENTS_TRC_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'document_type', type: 'string', description: 'Confirmed parent residence permit type' },
  { key: 'relationship', type: 'string', description: 'Father, Mother, or Both' },
];

const APOSTILLE_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'linked_qualification', type: 'string', description: 'Linked qualification (SSC, HSC, or Bachelor)' },
  { key: 'apostille_date', type: 'date', description: 'Apostille date in ISO YYYY-MM-DD if present' },
];

const HOUSE_CONTRACT_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'present_address', type: 'string', description: 'Property/present address only; exclude landlord or financial terms' },
];

const ASYLUM_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'asylum_proof_present', type: 'boolean_text', description: 'yes or no confirming asylum proof document is present' },
  { key: 'relevant_date', type: 'date', description: 'Document or application date in ISO YYYY-MM-DD if shown' },
];

const FILE_ONLY_FIELDS: readonly DocumentFieldRule[] = [
  { key: 'document_type', type: 'string', description: 'Confirmed file category label' },
];

export const DOCUMENT_SCHEMAS: Readonly<Record<string, DocumentSchemaSpec>> = {
  PASSPORT: {
    category: 'PASSPORT', fileOnly: false, fields: PASSPORT_FIELDS,
    dataMinimizationNote: 'Extract only bio-page identity fields and MRZ line 2.',
  },
  SSC_CERT: {
    category: 'SSC_CERT', fileOnly: false, fields: academicFields('ssc'),
    dataMinimizationNote: 'Extract SSC board/institution, GPA, scale, passing year; record source Certificate.',
  },
  SSC_TRANSCRIPT: {
    category: 'SSC_TRANSCRIPT', fileOnly: false, fields: academicFields('ssc'),
    dataMinimizationNote: 'Extract SSC board/institution, GPA, scale, passing year; record source Transcript.',
  },
  HSC_CERT: {
    category: 'HSC_CERT', fileOnly: false, fields: academicFields('hsc'),
    dataMinimizationNote: 'Extract HSC board/institution, GPA, scale, passing year; record source Certificate.',
  },
  HSC_TRANSCRIPT: {
    category: 'HSC_TRANSCRIPT', fileOnly: false, fields: academicFields('hsc'),
    dataMinimizationNote: 'Extract HSC board/institution, GPA, scale, passing year; record source Transcript.',
  },
  BACHELOR_CERT: {
    category: 'BACHELOR_CERT', fileOnly: false, fields: BACHELOR_FIELDS,
    dataMinimizationNote: 'Extract university, subject, GPA/CGPA, scale, passing year; source Certificate.',
  },
  BACHELOR_TRANSCRIPT: {
    category: 'BACHELOR_TRANSCRIPT', fileOnly: false, fields: BACHELOR_FIELDS,
    dataMinimizationNote: 'Extract university, subject, GPA/CGPA, scale, passing year; source Transcript.',
  },
  IELTS_LANGUAGE: {
    category: 'IELTS_LANGUAGE', fileOnly: false, fields: IELTS_FIELDS,
    dataMinimizationNote: 'Never infer IELTS bands for other language exams.',
  },
  MOI: {
    category: 'MOI', fileOnly: false, fields: MOI_FIELDS,
    dataMinimizationNote: 'Extract institution, medium language, and optional issue date.',
  },
  APPLICANT_TRC: {
    category: 'APPLICANT_TRC', fileOnly: false, fields: APPLICANT_TRC_FIELDS,
    dataMinimizationNote: 'Extract permit type, issuing country, and expiry date only.',
  },
  APPLICANT_VISA: {
    category: 'APPLICANT_VISA', fileOnly: false, fields: APPLICANT_VISA_FIELDS,
    dataMinimizationNote: 'Extract visa type, issuing country, and expiry date only.',
  },
  FATHER_NID: {
    category: 'FATHER_NID', fileOnly: false, fields: NID_FIELDS,
    dataMinimizationNote: 'Confirm type, relationship and side only; do not extract extra NID numbers.',
  },
  MOTHER_NID: {
    category: 'MOTHER_NID', fileOnly: false, fields: NID_FIELDS,
    dataMinimizationNote: 'Confirm type, relationship and side only; do not extract extra NID numbers.',
  },
  PARENTS_TRC: {
    category: 'PARENTS_TRC', fileOnly: false, fields: PARENTS_TRC_FIELDS,
    dataMinimizationNote: 'Confirm parent residence card type and relationship only.',
  },
  HSC_APOSTILLE: {
    category: 'HSC_APOSTILLE', fileOnly: false, fields: APOSTILLE_FIELDS,
    dataMinimizationNote: 'Extract linked qualification and date only; do not claim authenticity.',
  },
  SSC_APOSTILLE: {
    category: 'SSC_APOSTILLE', fileOnly: false, fields: APOSTILLE_FIELDS,
    dataMinimizationNote: 'Extract linked qualification and date only; do not claim authenticity.',
  },
  BACHELOR_APOSTILLE: {
    category: 'BACHELOR_APOSTILLE', fileOnly: false, fields: APOSTILLE_FIELDS,
    dataMinimizationNote: 'Extract linked qualification and date only; do not claim authenticity.',
  },
  HOUSE_CONTRACT: {
    category: 'HOUSE_CONTRACT', fileOnly: false, fields: HOUSE_CONTRACT_FIELDS,
    dataMinimizationNote: 'Extract present address only; avoid landlord or financial details.',
  },
  ASYLUM_APPLICATION: {
    category: 'ASYLUM_APPLICATION', fileOnly: false, fields: ASYLUM_FIELDS,
    dataMinimizationNote: 'Confirm proof present and relevant date only; NEVER extract asylum narrative.',
  },
  OWN_PICTURE: {
    category: 'OWN_PICTURE', fileOnly: true, fields: FILE_ONLY_FIELDS,
    dataMinimizationNote: 'File-only category; confirm presence and type only.',
  },
  BACHELOR_SYLLABUS: { category: 'BACHELOR_SYLLABUS', fileOnly: true, fields: FILE_ONLY_FIELDS, dataMinimizationNote: 'Confirm bachelor syllabus file and type only.' },
  SPONSOR_DOCUMENTS: { category: 'SPONSOR_DOCUMENTS', fileOnly: true, fields: FILE_ONLY_FIELDS, dataMinimizationNote: 'Staff defines applicant-specific parts; never infer sponsor requirements or extract third-party details.' },
  CV: {
    category: 'CV', fileOnly: true, fields: FILE_ONLY_FIELDS,
    dataMinimizationNote: 'File-only category; confirm presence and type only.',
  },
  RECOMMENDATION: {
    category: 'RECOMMENDATION', fileOnly: true, fields: FILE_ONLY_FIELDS,
    dataMinimizationNote: 'File-only category; confirm presence and type only.',
  },
  AWARDS: {
    category: 'AWARDS', fileOnly: true, fields: FILE_ONLY_FIELDS,
    dataMinimizationNote: 'File-only category; confirm presence and type only.',
  },
  JOB_EXPERIENCE: {
    category: 'JOB_EXPERIENCE', fileOnly: true, fields: FILE_ONLY_FIELDS,
    dataMinimizationNote: 'File-only category; confirm presence and type only.',
  },
};

export function schemaSpecFor(documentType: string): DocumentSchemaSpec {
  return DOCUMENT_SCHEMAS[documentType] ?? {
    category: 'UNKNOWN',
    fileOnly: true,
    fields: FILE_ONLY_FIELDS,
    dataMinimizationNote: 'Unknown document type; confirm classification before permanent save.',
  };
}

const FIELD_OBJECT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    raw: { type: 'STRING', nullable: true },
    value: { type: 'STRING', nullable: true },
    status: { type: 'STRING', enum: ['found', 'not_found', 'conflict'] },
    page: { type: 'INTEGER', nullable: true },
    evidence: { type: 'STRING', nullable: true },
    reason: { type: 'STRING', nullable: true },
  },
  required: ['raw', 'value', 'status', 'page', 'evidence'],
} as const;

// Builds a Vertex-compatible responseSchema with explicit named properties (no additionalProperties).
export function buildVertexResponseSchema(documentType: string): Record<string, unknown> {
  const spec = schemaSpecFor(documentType);
  const fieldProperties: Record<string, unknown> = {};
  for (const field of spec.fields) {
    fieldProperties[field.key] = FIELD_OBJECT_SCHEMA;
  }
  return {
    type: 'OBJECT',
    properties: {
      schema_version: { type: 'STRING' },
      document_type: { type: 'STRING' },
      fields: {
        type: 'OBJECT',
        properties: fieldProperties,
        required: spec.fields.map((f) => f.key),
      },
      warnings: { type: 'ARRAY', items: { type: 'STRING' } },
    },
    required: ['schema_version', 'document_type', 'fields', 'warnings'],
  };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PARTIAL_DATE = /^\d{4}(-\d{2})?$/;
const ISO3_CODE = /^[A-Z]{3}$/;
const BOOLEAN_TEXT = /^(yes|no)$/i;

const LEGACY_FIELD_ALIASES: Readonly<Record<string, readonly string[]>> = {
  PASSPORT: ['expiry_date'],
  SSC_CERT: ['institution', 'gpa', 'grading_scale', 'passing_year'],
  SSC_TRANSCRIPT: ['institution', 'gpa', 'grading_scale', 'passing_year'],
  HSC_CERT: ['institution', 'gpa', 'grading_scale', 'passing_year'],
  HSC_TRANSCRIPT: ['institution', 'gpa', 'grading_scale', 'passing_year'],
  BACHELOR_CERT: ['gpa', 'passing_year'],
  BACHELOR_TRANSCRIPT: ['gpa', 'passing_year'],
  IELTS_LANGUAGE: ['test_name'],
  MOI: ['institution', 'medium_language'],
  ASYLUM_APPLICATION: ['proof_present'],
};

export interface SemanticValidationResult {
  readonly warnings: string[];
  readonly fields: Record<string, ExtractedField>;
}

// Verifies extracted values against OCR evidence anchors, ISO dates, expiry, and numeric bounds.
export function validateExtractedSemantics(
  envelope: ExtractionEnvelope,
  ocrFullText: string,
  nowIso: string,
): SemanticValidationResult {
  const spec = schemaSpecFor(envelope.document_type);
  const warnings = [...envelope.warnings];
  const allowedKeys = new Set<string>([
    ...spec.fields.map((f) => f.key),
    ...(LEGACY_FIELD_ALIASES[spec.category] ?? []),
  ]);
  const fields: Record<string, ExtractedField> = {};
  for (const [key, value] of Object.entries(envelope.fields)) {
    if (!allowedKeys.has(key)) {
      warnings.push(`UNDECLARED_FIELD_STRIPPED:${key}`);
      continue;
    }
    fields[key] = value;
  }
  const normalizedOcr = ocrFullText.toLowerCase().replace(/\s+/g, ' ');
  const today = nowIso.slice(0, 10);

  for (const rule of spec.fields) {
    const field = fields[rule.key];
    if (!field) continue;
    if (field.status === 'not_found') {
      if (field.reason === undefined || field.reason === null || field.reason.trim().length === 0) {
        warnings.push(`MISSING_NOT_FOUND_REASON:${rule.key}`);
      }
      continue;
    }
    if (field.status !== 'found') continue;

    if (field.value === null) {
      warnings.push(`FOUND_WITH_NULL_VALUE:${rule.key}`);
    }

    if (normalizedOcr.length > 0 && !spec.fileOnly) {
      if (field.evidence === null || field.evidence.trim().length === 0) {
        warnings.push(`MISSING_EVIDENCE_ANCHOR:${rule.key}`);
      } else {
        const snippet = field.evidence.toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
        if (!normalizedOcr.includes(snippet)) {
          warnings.push(`EVIDENCE_ANCHOR_UNVERIFIED:${rule.key}`);
        }
      }
    }

    if (rule.type === 'date' && typeof field.value === 'string') {
      if (!ISO_DATE.test(field.value) && !PARTIAL_DATE.test(field.value)) {
        warnings.push(`INVALID_DATE_FORMAT:${rule.key}`);
      } else if (ISO_DATE.test(field.value) && rule.key.includes('expiry') && field.value < today) {
        warnings.push(`DOCUMENT_EXPIRED:${rule.key}`);
      }
    }

    if (rule.type === 'iso3' && field.value !== null) {
      if (typeof field.value !== 'string' || !ISO3_CODE.test(field.value.trim())) {
        warnings.push(`INVALID_ISO3_CODE:${rule.key}`);
      }
    }

    if (rule.type === 'boolean_text' && field.value !== null) {
      if (typeof field.value !== 'string' || !BOOLEAN_TEXT.test(field.value.trim())) {
        warnings.push(`INVALID_BOOLEAN_TEXT:${rule.key}`);
      }
    }

    if (rule.type === 'number' && field.value !== null) {
      const numeric = typeof field.value === 'number' ? field.value : Number(field.value);
      if (Number.isNaN(numeric) || numeric < 0) {
        warnings.push(`INVALID_NUMERIC:${rule.key}`);
      } else {
        fields[rule.key] = { ...field, value: numeric };
      }
    }
  }

  return { warnings: [...new Set(warnings)], fields };
}
