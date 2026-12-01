import { sanitizeExportCell } from './sheet-mapping.js';

export type WorkbookSchema = 'legacy' | 'production-2027';

// Exact 72 headers from live `Information` (gid=0) + Col BU `Missing Documents`.
export const PRODUCTION_2027_HEADERS = [
  'Full name ',
  'Assigned email',
  'First name',
  'Surname',
  'Date of birth',
  'Place of birth',
  'Permanent addres',
  'Mobile number',
  "Candidate's own email",
  'Present address',
  'Passport Number',
  'Passport Issue date',
  'Passport Expiry date',
  'Italian Codice Fiscale',
  'Codice Fiscale Source',
  '12th grade certificate name ',
  '12th grade GPA',
  '12th grade Board',
  '12th grade college',
  '12th grade result publication',
  '12th grade legalization',
  'Language Certificate',
  'Language certificate score',
  'Language certificate reading',
  'Language certificate Listening',
  'Language certificate Writing ',
  ' Language certificate Speaking ',
  'Language certificate minimum band score ',
  'Language certificate date',
  'Bachelor GPA ',
  'Bachelor University ',
  'Bachelor Subject',
  'Bachelor passing year',
  'Bahcelor GPA scale and minimum passing grade',
  'bachelor legalization',
  'stduent checked',
  'CV Status',
  'Desired Program (optional)',
  'Desired University ',
  'Desired City',
  'Work Experience (optional)',
  'Nationality',
  '12th grade Group',
  '10th grade certificate name',
  '10th grade GPA',
  '10th grade School',
  '10th grade Board',
  '10th grade Result Publication',
  '10th grade Group',
  '10th grade legalization ',
  'Money received',
  'money Spent',
  'Gender',
  'passport issuing Authority',
  "Mother's full name",
  "Father's full name",
  'Emergency contact',
  '12th grade GPA scale',
  '10th grade GPA scale',
  'Target degree level',
  'TRP number',
  'TRP issue date',
  'TRP expiry date',
  'VIsa issue date',
  'Visa expiry date',
  'Drive path/ Drive URL',
  'Standardized Test (GRE/TOLC/Cents/SAT)',
  'Standardized Test (GRE/TOLC/Cents/SAT) score',
  'CIMEA status',
  'SOP status',
  'Universitaly status',
  'Present Documents',
  'Missing Documents',
] as const;

export const PRODUCTION_2027_PASSPORT_HEADER = 'Passport Number';
export const PRODUCTION_2027_PRESENT_DOCS_HEADER = 'Present Documents';
export const PRODUCTION_2027_MISSING_DOCS_HEADER = 'Missing Documents';

export const PRODUCTION_2027_STAFF_OWNED: ReadonlySet<string> = new Set([
  'Assigned email',
  'Money received',
  'money Spent',
  'stduent checked',
  'CV Status',
  'CIMEA status',
  'SOP status',
  'Universitaly status',
  'Emergency contact',
]);

export function isProduction2027StaffOwned(header: string): boolean {
  return PRODUCTION_2027_STAFF_OWNED.has(header);
}

export function isProduction2027ProtectedHeader(header: string): boolean {
  return header === PRODUCTION_2027_PASSPORT_HEADER;
}

export const PRODUCTION_2027_DOC_LABEL: Readonly<Record<string, string>> = {
  PASSPORT: 'passport',
  OWN_PICTURE: 'Applicant Picture',
  BACHELOR_CERT: 'Bachelor Certificate',
  BACHELOR_TRANSCRIPT: 'Bachelor Transcript',
  BACHELOR_SYLLABUS: 'Bachelor Syllabus',
  BACHELOR_APOSTILLE: 'Bachelor Apostille',
  HSC_CERT: 'HSC certificate',
  HSC_TRANSCRIPT: 'HSC transcript',
  HSC_APOSTILLE: 'HSC Apostille',
  SSC_CERT: 'SSC certificate',
  SSC_TRANSCRIPT: 'SSC transcript',
  SSC_APOSTILLE: 'SSC apostille',
  FATHER_NID: 'Father NID',
  MOTHER_NID: 'Mother NID',
  RECOMMENDATION: 'Recommendation letter',
  JOB_EXPERIENCE: 'Job experience',
  AWARDS: 'Awards',
  CV: 'CV',
  IELTS_LANGUAGE: 'IELTS',
  MOI: 'Medium of Instruction',
  APPLICANT_TRC: 'Applicant own Temporary Residence Permit(TRP)',
  APPLICANT_VISA: 'Applicant Visa',
  PARENTS_TRC: 'Parents Residence Permit',
  SPONSOR_DOCUMENTS: 'Sponsor documents',
  HOUSE_CONTRACT: 'House contract',
  ASYLUM_APPLICATION: 'Asylum Application',
};

export function production2027DocLabel(category: string): string {
  return PRODUCTION_2027_DOC_LABEL[category] ?? category;
}

export function mergePresentDocuments(
  existingCell: string | undefined,
  savedCategories: readonly string[],
): string {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string): void => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    tokens.push(trimmed);
  };
  if (existingCell) {
    for (const part of existingCell.split(',')) push(part);
  }
  for (const cat of savedCategories) {
    push(production2027DocLabel(cat));
  }
  return tokens.join(', ');
}

export function formatMissingDocuments(missingCategories: readonly string[]): string {
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const cat of missingCategories) {
    const label = production2027DocLabel(cat).trim();
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tokens.push(label);
  }
  return tokens.join(', ');
}

export function formatLegalizationValue(hasApostilleDoc: boolean, rawField?: string): string | undefined {
  if (hasApostilleDoc || /apostil/i.test(rawField ?? '')) return 'Apostilled';
  if (/(mofa|ministry of foreign|education board|board attest|attested)/i.test(rawField ?? '')) {
    return 'MoFA Attested';
  }
  return undefined;
}

const FIELD_TO_HEADER_2027: Readonly<Record<string, string>> = {
  full_name: 'Full name ',
  given_names: 'First name',
  surname: 'Surname',
  date_of_birth: 'Date of birth',
  place_of_birth: 'Place of birth',
  permanent_address: 'Permanent addres',
  mobile_number: 'Mobile number',
  email: "Candidate's own email",
  present_address: 'Present address',
  passport_number: 'Passport Number',
  passport_issue_date: 'Passport Issue date',
  issue_date: 'Passport Issue date',
  passport_expiry_date: 'Passport Expiry date',
  expiry_date: 'Passport Expiry date',
  codice_fiscale: 'Italian Codice Fiscale',
  codice_fiscale_status: 'Codice Fiscale Source',
  hsc_certificate_name: '12th grade certificate name ',
  hsc_gpa: '12th grade GPA',
  hsc_institution: '12th grade Board',
  hsc_board: '12th grade Board',
  hsc_college: '12th grade college',
  hsc_result_date: '12th grade result publication',
  hsc_group: '12th grade Group',
  hsc_grading_scale: '12th grade GPA scale',
  test_name: 'Language Certificate',
  language_test_type: 'Language Certificate',
  overall_score: 'Language certificate score',
  reading_score: 'Language certificate reading',
  listening_score: 'Language certificate Listening',
  writing_score: 'Language certificate Writing ',
  speaking_score: ' Language certificate Speaking ',
  test_date: 'Language certificate date',
  bachelor_gpa: 'Bachelor GPA ',
  bachelor_university: 'Bachelor University ',
  bachelor_institution: 'Bachelor University ',
  bachelor_subject: 'Bachelor Subject',
  bachelor_passing_year: 'Bachelor passing year',
  bachelor_grading_scale: 'Bahcelor GPA scale and minimum passing grade',
  desired_program: 'Desired Program (optional)',
  desired_university: 'Desired University ',
  desired_city: 'Desired City',
  nationality: 'Nationality',
  ssc_certificate_name: '10th grade certificate name',
  ssc_gpa: '10th grade GPA',
  ssc_school: '10th grade School',
  ssc_institution: '10th grade Board',
  ssc_board: '10th grade Board',
  ssc_result_date: '10th grade Result Publication',
  ssc_group: '10th grade Group',
  ssc_grading_scale: '10th grade GPA scale',
  issuing_authority: 'passport issuing Authority',
  passport_issuing_authority: 'passport issuing Authority',
  mother_name: "Mother's full name",
  father_name: "Father's full name",
  trp_number: 'TRP number',
  trc_number: 'TRP number',
  trc_issue_date: 'TRP issue date',
  trc_expiry_date: 'TRP expiry date',
  visa_issue_date: 'VIsa issue date',
  visa_expiry_date: 'Visa expiry date',
  standardized_test_name: 'Standardized Test (GRE/TOLC/Cents/SAT)',
  standardized_test_score: 'Standardized Test (GRE/TOLC/Cents/SAT) score',
};

const HEADER_TO_FIELD_2027: Readonly<Record<string, string>> = (() => {
  const inverse: Record<string, string> = {};
  for (const [key, header] of Object.entries(FIELD_TO_HEADER_2027)) {
    if (inverse[header] === undefined) inverse[header] = key;
  }
  inverse['Target degree level'] = 'degree_type';
  inverse['Gender'] = 'sex';
  inverse['Drive path/ Drive URL'] = 'drive_folder_url';
  inverse['Present Documents'] = 'present_documents';
  inverse['Missing Documents'] = 'missing_documents';
  return inverse;
})();

export function production2027HeaderToFieldKey(header: string): string {
  return HEADER_TO_FIELD_2027[header]
    ?? header.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

export interface Production2027ProjectionInput {
  readonly fullName: string;
  readonly degree?: string;
  readonly folderUrl?: string | null;
  readonly fields: Readonly<Record<string, string>>;
  readonly savedCategories: readonly string[];
  readonly missingMandatoryCategories: readonly string[];
  readonly existingPresentDocuments?: string;
}

function formatDegreeLevel(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'MASTER' || upper === "MASTER'S") return "Master's";
  if (upper === 'BACHELOR' || upper === "BACHELOR'S") return "Bachelor's";
  return raw.trim();
}

function formatGender(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'M' || upper === 'MALE') return 'Male';
  if (upper === 'F' || upper === 'FEMALE') return 'Female';
  return raw.trim();
}

export function projectProduction2027Row(input: Production2027ProjectionInput): Record<string, string> {
  const out: Record<string, string> = {};
  const setSafe = (header: string, value: string | undefined, skipFormulaSanitize = false): void => {
    if (value === undefined || value === '' || isProduction2027StaffOwned(header)) return;
    out[header] = skipFormulaSanitize ? value : sanitizeExportCell(value);
  };

  setSafe('Full name ', input.fullName);
  setSafe('Target degree level', formatDegreeLevel(input.degree));
  if (input.folderUrl) {
    setSafe('Drive path/ Drive URL', input.folderUrl, true);
  }

  for (const [key, value] of Object.entries(input.fields)) {
    if (key === 'sex' || key === 'gender') {
      setSafe('Gender', formatGender(value));
      continue;
    }
    const header = FIELD_TO_HEADER_2027[key];
    if (header !== undefined) {
      // Mobile numbers start with '+' and SheetsRestAdapter writes with valueInputOption='RAW'.
      setSafe(header, value, key === 'mobile_number');
    }
  }

  // Compute minimum language band score when all 4 band scores are numeric.
  const bands = ['reading_score', 'listening_score', 'writing_score', 'speaking_score']
    .map((k) => Number(input.fields[k]))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (bands.length === 4) {
    setSafe('Language certificate minimum band score ', String(Math.min(...bands)));
  }

  const savedSet = new Set(input.savedCategories);
  const hscLeg = formatLegalizationValue(savedSet.has('HSC_APOSTILLE'), input.fields['hsc_legalization']);
  if (hscLeg) setSafe('12th grade legalization', hscLeg);
  const sscLeg = formatLegalizationValue(savedSet.has('SSC_APOSTILLE'), input.fields['ssc_legalization']);
  if (sscLeg) setSafe('10th grade legalization ', sscLeg);
  const bachLeg = formatLegalizationValue(savedSet.has('BACHELOR_APOSTILLE'), input.fields['bachelor_legalization']);
  if (bachLeg) setSafe('bachelor legalization', bachLeg);

  const presentDocs = mergePresentDocuments(input.existingPresentDocuments, input.savedCategories);
  if (presentDocs) setSafe(PRODUCTION_2027_PRESENT_DOCS_HEADER, presentDocs);

  const missingDocs = formatMissingDocuments(input.missingMandatoryCategories);
  setSafe(PRODUCTION_2027_MISSING_DOCS_HEADER, missingDocs);

  return out;
}
