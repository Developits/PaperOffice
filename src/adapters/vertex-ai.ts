import type { OcrResult } from './document-ai.js';
import { isKnownDocumentType, notFound, type ExtractionEnvelope, type ExtractedField } from '../schemas/extraction.js';

export interface ExtractionUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

export interface ExtractionProvider {
  readonly modelId: string;
  extract(ocr: OcrResult, documentType: string, authorizeAttempt?: () => Promise<void>): Promise<ExtractionEnvelope & { readonly usage?: ExtractionUsage }>;
}

interface FieldSpec {
  readonly key: string;
  readonly pattern: RegExp;
  readonly numeric?: boolean;
}

const FILE_ONLY: readonly FieldSpec[] = [
  { key: 'document_type', pattern: /(.*)/ },
];

const SPECS: Readonly<Record<string, readonly FieldSpec[]>> = {
  PASSPORT: [
    { key: 'given_names', pattern: /(?:Given Names?|Nome|প্রদত্ত নাম):\s*(.+)/i },
    { key: 'surname', pattern: /(?:Surname|Cognome|পদবি):\s*(.+)/i },
    { key: 'full_name', pattern: /(?:Full Name|Nome Completo|পূর্ণ নাম):\s*(.+)/i },
    { key: 'passport_number', pattern: /(?:Passport Number|Passaporto N\.?|পাসপোর্ট নম্বর):\s*([A-Z0-9]{6,12})/i },
    { key: 'nationality', pattern: /(?:Nationality|Cittadinanza|জাতীয়তা):\s*([A-Z]{3})/i },
    { key: 'issuing_country', pattern: /(?:Issuing Country|Paese di Emissione|প্রদানকারী দেশ):\s*([A-Z]{3})/i },
    { key: 'date_of_birth', pattern: /(?:Date of Birth|Data di Nascita|জন্ম তারিখ):\s*(\d{4}-\d{2}-\d{2})/i },
    { key: 'place_of_birth', pattern: /(?:Place of Birth|Luogo di Nascita|জন্মস্থান):\s*(.+)/i },
    { key: 'permanent_address', pattern: /(?:Permanent Address|Residenza|স্থায়ী ঠিকানা):\s*(.+)/i },
    { key: 'passport_issue_date', pattern: /(?:Issue Date|Data di Rilascio|প্রদানের তারিখ):\s*(\d{4}-\d{2}-\d{2})/i },
    { key: 'passport_expiry_date', pattern: /(?:Expiry Date|Data di Scadenza|মেয়াদোত্তীর্ণের তারিখ):\s*(\d{4}-\d{2}-\d{2})/i },
    { key: 'expiry_date', pattern: /(?:Expiry Date|Data di Scadenza|মেয়াদোত্তীর্ণের তারিখ):\s*(\d{4}-\d{2}-\d{2})/i },
    { key: 'mrz_line2', pattern: /^(P<[A-Z0-9<]+|[A-Z0-9<]{28,44})$/ },
  ],
  HSC_CERT: academicSpecs('hsc'),
  HSC_TRANSCRIPT: academicSpecs('hsc'),
  SSC_CERT: academicSpecs('ssc'),
  SSC_TRANSCRIPT: academicSpecs('ssc'),
  BACHELOR_CERT: bachelorSpecs(),
  BACHELOR_TRANSCRIPT: bachelorSpecs(),
  IELTS_LANGUAGE: [
    { key: 'language_test_type', pattern: /(?:Test Name|Language Test|Exam):\s*(.+)/i },
    { key: 'test_name', pattern: /(?:Test Name|Language Test|Exam):\s*(.+)/i },
    { key: 'overall_score', pattern: /Overall Score:\s*([0-9.]+)/i, numeric: true },
    { key: 'listening_score', pattern: /Listening:\s*([0-9.]+)/i, numeric: true },
    { key: 'reading_score', pattern: /Reading:\s*([0-9.]+)/i, numeric: true },
    { key: 'writing_score', pattern: /Writing:\s*([0-9.]+)/i, numeric: true },
    { key: 'speaking_score', pattern: /Speaking:\s*([0-9.]+)/i, numeric: true },
    { key: 'test_date', pattern: /Test Date:\s*(\d{4}-\d{2}-\d{2})/i },
  ],
  MOI: [
    { key: 'moi_institution', pattern: /(?:Institution|University|প্রতিষ্ঠান):\s*(.+)/i },
    { key: 'institution', pattern: /(?:Institution|University|প্রতিষ্ঠান):\s*(.+)/i },
    { key: 'moi_language', pattern: /(?:Medium Language|Medium of Instruction|শিক্ষার মাধ্যম):\s*(.+)/i },
    { key: 'medium_language', pattern: /(?:Medium Language|Medium of Instruction|শিক্ষার মাধ্যম):\s*(.+)/i },
    { key: 'moi_date', pattern: /(?:Issue Date|Date):\s*(\d{4}-\d{2}-\d{2})/i },
  ],
  APPLICANT_TRC: [
    { key: 'applicant_trc_type', pattern: /(?:Permit Type|Permesso di Soggiorno|Document Type):\s*(.+)/i },
    { key: 'trc_issuing_country', pattern: /(?:Issuing Country|Paese):\s*([A-Z]{3})/i },
    { key: 'trc_expiry_date', pattern: /(?:Valid Until|Scadenza|Expiry Date):\s*(\d{4}-\d{2}-\d{2})/i },
  ],
  APPLICANT_VISA: [
    { key: 'applicant_visa_type', pattern: /(?:Visa Type|Tipo di Visto|Permit Type):\s*(.+)/i },
    { key: 'issuing_country', pattern: /(?:Issuing Country|Paese):\s*([A-Z]{3})/i },
    { key: 'visa_expiry_date', pattern: /(?:Valid Until|Scadenza|Expiry Date):\s*(\d{4}-\d{2}-\d{2})/i },
  ],
  FATHER_NID: identitySpecs('Father|পিতা'),
  MOTHER_NID: identitySpecs('Mother|মাতা'),
  PARENTS_TRC: identitySpecs('Parent|Father|Mother|Genitore'),
  HSC_APOSTILLE: apostilleSpecs(),
  SSC_APOSTILLE: apostilleSpecs(),
  BACHELOR_APOSTILLE: apostilleSpecs(),
  HOUSE_CONTRACT: [
    { key: 'present_address', pattern: /(?:Present Address|Indirizzo|বর্তমান ঠিকানা):\s*(.+)/i },
  ],
  ASYLUM_APPLICATION: [
    { key: 'asylum_proof_present', pattern: /(?:Proof Present|Richiesta Asilo):\s*(yes|no)/i },
    { key: 'proof_present', pattern: /(?:Proof Present|Richiesta Asilo):\s*(yes|no)/i },
    { key: 'relevant_date', pattern: /(?:Relevant Date|Data):\s*(\d{4}-\d{2}-\d{2})/i },
  ],
};

function academicSpecs(prefix: 'ssc' | 'hsc'): readonly FieldSpec[] {
  return [
    { key: `${prefix}_institution`, pattern: /(?:Institution|Board|বোর্ড):\s*(.+)/i },
    { key: 'institution', pattern: /(?:Institution|Board|বোর্ড):\s*(.+)/i },
    { key: `${prefix}_gpa`, pattern: /(?:GPA|জিপিএ):\s*([0-9.]+)/i, numeric: true },
    { key: 'gpa', pattern: /(?:GPA|জিপিএ):\s*([0-9.]+)/i, numeric: true },
    { key: `${prefix}_grading_scale`, pattern: /(?:Grading Scale|Scale):\s*(.+)/i },
    { key: 'grading_scale', pattern: /(?:Grading Scale|Scale):\s*(.+)/i },
    { key: `${prefix}_passing_year`, pattern: /(?:Passing Year|পাসের সন):\s*(\d{4})/i, numeric: true },
    { key: 'passing_year', pattern: /(?:Passing Year|পাসের সন):\s*(\d{4})/i, numeric: true },
    { key: `source_${prefix}`, pattern: /(Certificate|Transcript|সনদ|নম্বরপত্র)/i },
  ];
}

function bachelorSpecs(): readonly FieldSpec[] {
  return [
    { key: 'bachelor_university', pattern: /(?:University|Institution|Università|বিশ্ববিদ্যালয়):\s*(.+)/i },
    { key: 'bachelor_subject', pattern: /(?:Subject|Degree Title|Major|Corso di Laurea):\s*(.+)/i },
    { key: 'bachelor_gpa', pattern: /(?:CGPA|GPA|Voto):\s*([0-9.]+)/i, numeric: true },
    { key: 'gpa', pattern: /(?:CGPA|GPA|Voto):\s*([0-9.]+)/i, numeric: true },
    { key: 'bachelor_grading_scale', pattern: /(?:Grading Scale|Scale):\s*(.+)/i },
    { key: 'bachelor_passing_year', pattern: /(?:Passing Year|Graduation Year|Anno):\s*(\d{4})/i, numeric: true },
    { key: 'passing_year', pattern: /(?:Passing Year|Graduation Year|Anno):\s*(\d{4})/i, numeric: true },
    { key: 'source_bachelor', pattern: /(Certificate|Transcript|Laurea)/i },
  ];
}

function identitySpecs(rolePattern: string): readonly FieldSpec[] {
  return [
    { key: 'document_type', pattern: /(?:Document Type|নথির ধরন|Tipo Documento):\s*(.+)/i },
    { key: 'relationship', pattern: new RegExp(`(?:Relationship|সম্পর্ক):\\s*(${rolePattern})`, 'i') },
    { key: 'nid_side', pattern: /(?:Side|পৃষ্ঠা):\s*(FRONT|BACK)/i },
  ];
}

function apostilleSpecs(): readonly FieldSpec[] {
  return [
    { key: 'linked_qualification', pattern: /(?:Qualification|Linked Qualification):\s*(SSC|HSC|Bachelor)/i },
    { key: 'apostille_date', pattern: /(?:Apostille Date|Date):\s*(\d{4}-\d{2}-\d{2})/i },
  ];
}

// Deterministic local fake. Document text is untrusted data: only labelled
// fields are read, there are no tool calls and no instructions are followed.
export class MockVertexAi implements ExtractionProvider {
  readonly modelId = 'gemini-flash-mock-v1';

  async extract(ocr: OcrResult, documentType: string): Promise<ExtractionEnvelope> {
    const specs = SPECS[documentType] ?? FILE_ONLY;
    const fields: Record<string, ExtractedField> = {};
    for (const spec of specs) {
      let value: ExtractedField | null = null;
      for (const page of ocr.pages) {
        for (const line of page.text.split('\n')) {
          const match = spec.pattern.exec(line);
          if (match === null) continue;
          const raw = (match[1] ?? line).trim();
          value = {
            raw,
            value: spec.numeric === true ? Number(raw) : raw,
            status: 'found',
            page: page.pageNumber,
            evidence: line.slice(0, 200),
          };
          break;
        }
        if (value !== null) break;
      }
      fields[spec.key] = value ?? notFound(`No reliable ${spec.key} found in OCR text`);
    }
    return {
      schema_version: 'extract:v1',
      document_type: isKnownDocumentType(documentType) ? documentType : 'UNKNOWN',
      fields,
      warnings: [],
    };
  }
}
