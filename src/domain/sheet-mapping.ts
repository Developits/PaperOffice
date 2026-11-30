import { SHEET_HEADERS } from '../adapters/google.mock.js';

export const FIELD_KEY_TO_SHEET_HEADER: Readonly<Record<string, string>> = {
  student_uuid: 'Student UUID',
  profile_revision: 'Profile Revision',
  passport_number: 'Student ID (passport number)',
  issuing_country: 'Passport Issuing Country',
  owner: 'Owner',
  current_country: 'Current Country',
  degree_type: 'Degree Type',
  visa_type: 'Visa Type',
  whatsapp_number: 'WhatsApp Number',

  // Identity
  given_names: 'Given Names',
  surname: 'Surname',
  full_name: 'Full Name',
  date_of_birth: 'Date of Birth',
  place_of_birth: 'Place of Birth',
  nationality: 'Nationality',
  passport_issue_date: 'Passport Issue Date',
  issue_date: 'Passport Issue Date',
  passport_expiry_date: 'Passport Expiry Date',
  expiry_date: 'Passport Expiry Date',
  permanent_address: 'Permanent Address',
  codice_fiscale: 'Codice Fiscale',
  codice_fiscale_status: 'Codice Fiscale Status',

  // Contact
  mobile_number: 'Mobile Number',
  email: 'Email',
  present_address: 'Present Address',

  // SSC
  ssc_gpa: 'SSC GPA',
  ssc_grading_scale: 'SSC Grading Scale',
  ssc_passing_year: 'SSC Passing Year',
  ssc_institution: 'SSC Board/Institution',
  ssc_board: 'SSC Board/Institution',

  // HSC
  hsc_gpa: 'HSC GPA',
  hsc_grading_scale: 'HSC Grading Scale',
  hsc_passing_year: 'HSC Passing Year',
  hsc_institution: 'HSC Board/Institution',
  hsc_board: 'HSC Board/Institution',

  // Bachelor
  bachelor_gpa: 'Bachelor GPA',
  bachelor_grading_scale: 'Bachelor Grading Scale',
  bachelor_university: 'Bachelor University',
  bachelor_institution: 'Bachelor University',
  bachelor_subject: 'Bachelor Subject',
  bachelor_passing_year: 'Bachelor Passing Year',

  // Language
  test_name: 'Language Test Type',
  language_test_type: 'Language Test Type',
  overall_score: 'Overall Score',
  listening_score: 'Listening',
  reading_score: 'Reading',
  writing_score: 'Writing',
  speaking_score: 'Speaking',
  test_date: 'Test Date',
  medium_language: 'MOI Language',
  moi_language: 'MOI Language',
  moi_institution: 'MOI Institution',

  // Residence
  applicant_trc_type: 'Applicant TRC Type',
  trc_issuing_country: 'TRC Issuing Country',
  trc_expiry_date: 'TRC Expiry Date',
  applicant_visa_type: 'Applicant Visa Type',
  visa_expiry_date: 'Visa Expiry Date',
  asylum_proof_present: 'Asylum Proof Present',
  proof_present: 'Asylum Proof Present',
};

export const SHEET_HEADER_TO_FIELD_KEY: Readonly<Record<string, string>> = (() => {
  const inverse: Record<string, string> = {};
  for (const [key, header] of Object.entries(FIELD_KEY_TO_SHEET_HEADER)) {
    if (inverse[header] === undefined) inverse[header] = key;
  }
  return inverse;
})();

export function fieldKeyToSheetHeader(fieldKey: string): string | null {
  const direct = FIELD_KEY_TO_SHEET_HEADER[fieldKey];
  if (direct !== undefined) return direct;
  const title = fieldKey.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
  return (SHEET_HEADERS as readonly string[]).includes(title) ? title : null;
}

export function sheetHeaderToFieldKey(header: string): string {
  return SHEET_HEADER_TO_FIELD_KEY[header]
    ?? header.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

// 0 -> 'A', 25 -> 'Z', 26 -> 'AA', ...
export function columnLetter(zeroBasedIndex: number): string {
  if (zeroBasedIndex < 0) throw new Error('INVALID_COLUMN_INDEX');
  let index = zeroBasedIndex;
  let letters = '';
  while (index >= 0) {
    letters = String.fromCharCode(65 + (index % 26)) + letters;
    index = Math.floor(index / 26) - 1;
  }
  return letters;
}

export function headerColumnLetter(header: string, headers: readonly string[] = SHEET_HEADERS): string | null {
  const idx = headers.indexOf(header);
  return idx === -1 ? null : columnLetter(idx);
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

export function extensionForMime(mimeType: string | null | undefined): string {
  return (mimeType ? MIME_EXTENSIONS[mimeType.toLowerCase()] : undefined) ?? 'pdf';
}

// Sanitizes path separators and control characters while preserving Unicode names.
export function sanitizeDriveSegment(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'Unnamed';
}

export interface DriveFilenameOptions {
  readonly fullName: string;
  readonly category: string;
  readonly mimeType?: string | null;
  readonly partCode?: string;
  readonly version?: number;
}

const CATEGORY_LABELS: Readonly<Record<string, string>> = {
  PASSPORT: 'Passport',
  HSC_CERT: '12th Grade Certificate',
  HSC_TRANSCRIPT: '12th Grade Transcript',
  SSC_CERT: '10th Grade Certificate',
  SSC_TRANSCRIPT: '10th Grade Transcript',
  FATHER_NID: 'Father NID',
  MOTHER_NID: 'Mother NID',
  OWN_PICTURE: 'Own Picture',
  CV: 'CV',
  IELTS_LANGUAGE: 'IELTS Language Certificate',
  MOI: 'Medium of Instruction',
  RECOMMENDATION: 'Recommendation Letter',
  AWARDS: 'Awards',
  JOB_EXPERIENCE: 'Job Experience',
  HSC_APOSTILLE: '12th Grade Apostille',
  SSC_APOSTILLE: '10th Grade Apostille',
  BACHELOR_TRANSCRIPT: 'Bachelor Transcript',
  BACHELOR_CERT: 'Bachelor Certificate',
  BACHELOR_APOSTILLE: 'Bachelor Apostille',
  BACHELOR_SYLLABUS: 'Bachelor Syllabus', SPONSOR_DOCUMENTS: 'Sponsor Documents (staff-defined)',
  APPLICANT_TRC: 'Applicant TRC',
  APPLICANT_VISA: 'Applicant Visa',
  PARENTS_TRC: 'Parents TRC',
  HOUSE_CONTRACT: 'House Contract',
  ASYLUM_APPLICATION: 'Asylum Application',
};

export function documentLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function buildDriveFilename(options: DriveFilenameOptions): string {
  const safeName = sanitizeDriveSegment(options.fullName);
  const label = CATEGORY_LABELS[options.category] ?? sanitizeDriveSegment(options.category);
  const partSuffix = (() => {
    const code = options.partCode?.toUpperCase();
    if (!code || code === 'SINGLE') return '';
    if (code === 'FRONT') return ' - Front';
    if (code === 'BACK') return ' - Back';
    if (code === 'FATHER') return ' - Father';
    if (code === 'MOTHER') return ' - Mother';
    return ` - ${sanitizeDriveSegment(code)}`;
  })();
  const versionSuffix = options.version !== undefined && options.version > 1 ? ` - v${options.version}` : '';
  const ext = extensionForMime(options.mimeType);
  return `${safeName} - ${label}${partSuffix}${versionSuffix}.${ext}`;
}

export function driveFileUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
}

export function driveFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}

// Neutralizes spreadsheet formula injection for exported/plain-text cells.
export function sanitizeExportCell(value: string): string {
  return /^[\s\u0000-\u001f]*[=+\-@]|^[\t\r\n]/.test(value) ? `'${value}` : value;
}
