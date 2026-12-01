import type { DriveFileRef, DrivePort, SheetsPort } from './google-port.js';
import {
  PRODUCTION_2027_HEADERS,
  PRODUCTION_2027_PASSPORT_HEADER,
  type WorkbookSchema,
} from '../domain/workbook-2027.js';
import { normalizePassportNumber } from '../security/hmac.js';

export interface DriveFile {
  readonly id: string;
  readonly name: string;
  readonly parentId: string;
  readonly size: number;
}

export const SHEET_HEADERS = [
  'Student UUID', 'Profile Revision', 'Student ID (passport number)', 'Passport Issuing Country',
  'Owner', 'Current Country', 'Degree Type', 'Visa Type', 'WhatsApp Number',
  'Given Names', 'Surname', 'Full Name', 'Date of Birth', 'Place of Birth', 'Nationality',
  'Passport Issue Date', 'Passport Expiry Date', 'Permanent Address',
  'Codice Fiscale', 'Codice Fiscale Status', 'Mobile Number', 'Email', 'Present Address',
  'SSC GPA', 'SSC Grading Scale', 'SSC Passing Year', 'SSC Board/Institution',
  'HSC GPA', 'HSC Grading Scale', 'HSC Passing Year', 'HSC Board/Institution',
  'Bachelor GPA', 'Bachelor Grading Scale', 'Bachelor University', 'Bachelor Subject',
  'Bachelor Passing Year', 'Language Test Type', 'Overall Score', 'Listening', 'Reading',
  'Writing', 'Speaking', 'Test Date', 'MOI Language', 'MOI Institution',
  'Applicant TRC Type', 'TRC Issuing Country', 'TRC Expiry Date', 'Applicant Visa Type',
  'Visa Expiry Date', 'Asylum Proof Present',
  'Drive Folder URL', 'Passport URL', 'HSC Certificate URL', 'HSC Transcript URL',
  'SSC Certificate URL', 'SSC Transcript URL', 'Father NID URL', 'Mother NID URL',
  'Own Picture URL', 'CV URL', 'IELTS/Language URL', 'MOI URL', 'Recommendations URL(s)',
  'Awards URL(s)', 'Job Experience URL(s)', 'HSC Apostille URL', 'SSC Apostille URL',
  'Bachelor Transcript URL', 'Bachelor Certificate URL', 'Bachelor Apostille URL',
  'Applicant TRC URL(s)', 'Applicant Visa URL(s)', 'Parents TRC URL(s)', 'House Contract URL',
  'Asylum Application URL', 'Mandatory Total', 'Mandatory Saved', 'Mandatory Exempt',
  'Missing Mandatory', 'Pending Review', 'Missing Optional', 'Progress Percent',
  'Application Status', 'Last Activity UTC', 'Last Sync UTC',
  'Desired Program', 'Desired University', 'Desired City', 'Bachelor Syllabus URL', 'Sponsor Documents URL(s)',
] as const;

const DOCUMENT_URL_HEADERS: Readonly<Record<string, string>> = {
  PASSPORT: 'Passport URL', HSC_CERT: 'HSC Certificate URL', HSC_TRANSCRIPT: 'HSC Transcript URL',
  SSC_CERT: 'SSC Certificate URL', SSC_TRANSCRIPT: 'SSC Transcript URL',
  FATHER_NID: 'Father NID URL', MOTHER_NID: 'Mother NID URL', OWN_PICTURE: 'Own Picture URL',
  CV: 'CV URL', IELTS_LANGUAGE: 'IELTS/Language URL', MOI: 'MOI URL',
  RECOMMENDATION: 'Recommendations URL(s)', AWARDS: 'Awards URL(s)',
  JOB_EXPERIENCE: 'Job Experience URL(s)', HSC_APOSTILLE: 'HSC Apostille URL',
  SSC_APOSTILLE: 'SSC Apostille URL', BACHELOR_TRANSCRIPT: 'Bachelor Transcript URL',
  BACHELOR_CERT: 'Bachelor Certificate URL', BACHELOR_APOSTILLE: 'Bachelor Apostille URL',
  APPLICANT_TRC: 'Applicant TRC URL(s)', APPLICANT_VISA: 'Applicant Visa URL(s)',
  PARENTS_TRC: 'Parents TRC URL(s)', HOUSE_CONTRACT: 'House Contract URL',
  ASYLUM_APPLICATION: 'Asylum Application URL',
  BACHELOR_SYLLABUS: 'Bachelor Syllabus URL', SPONSOR_DOCUMENTS: 'Sponsor Documents URL(s)',
};

export function documentUrlHeader(category: string): string {
  return DOCUMENT_URL_HEADERS[category] ?? `${category} URL`;
}

const PROTECTED = new Set<string>([
  'Student UUID', 'Profile Revision', 'Student ID (passport number)', 'Owner',
  'Mandatory Total', 'Mandatory Saved', 'Application Status', 'Last Sync UTC',
]);

export function isProtectedHeader(header: string): boolean {
  return PROTECTED.has(header);
}

export class MockDriveAdapter implements DrivePort {
  readonly folders = new Map<string, string>();
  readonly files = new Map<string, DriveFile>();
  readonly archived = new Map<string, DriveFile>();
  readonly trashed = new Set<string>();
  failOn: 'folder' | 'upload' | null = null;
  private nextId = 1;

  async generateId(): Promise<string> {
    const id = `gdrive-${this.nextId}`;
    this.nextId += 1;
    return id;
  }

  async createFolder(key: string, parentId: string): Promise<string> {
    if (this.failOn === 'folder') throw new Error('DRIVE_FOLDER_FAILED');
    const existing = this.folders.get(key);
    if (existing) return existing;
    const id = await this.generateId();
    this.folders.set(key, id);
    void parentId;
    return id;
  }

  async upload(id: string, name: string, parentId: string, size: number, _bytes?: Buffer): Promise<DriveFile> {
    if (this.failOn === 'upload') throw new Error('DRIVE_UPLOAD_FAILED');
    const existing = this.files.get(id);
    if (existing) return existing;
    const file: DriveFile = { id, name, parentId, size };
    this.files.set(id, file);
    return file;
  }

  async resolveFolder(key: string, parentId: string): Promise<string> {
    return this.createFolder(key, parentId);
  }

  async get(id: string): Promise<DriveFileRef | null> {
    return this.files.get(id) ?? null;
  }

  async archive(id: string, archiveKey: string): Promise<DriveFile | null> {
    const file = this.files.get(id);
    if (!file) return null;
    const archived: DriveFile = { ...file, name: `${archiveKey}/${file.name}` };
    this.archived.set(id, archived);
    return archived;
  }

  async trash(id: string): Promise<boolean> {
    const hadFile = this.files.delete(id);
    let hadFolder = false;
    for (const [key, folderId] of this.folders.entries()) {
      if (folderId === id) {
        this.folders.delete(key);
        hadFolder = true;
      }
    }
    if (hadFile || hadFolder) {
      this.trashed.add(id);
      return true;
    }
    return false;
  }
}

export class MockSheetsAdapter implements SheetsPort {
  readonly rows = new Map<number, Map<string, string>>();
  readonly schema: WorkbookSchema;
  readonly headers: readonly string[];
  actualHeaders: string[];
  failWrite = false;
  ambiguousWrite = false;

  constructor(options?: { readonly schema?: WorkbookSchema; readonly headers?: readonly string[] }) {
    this.schema = options?.schema ?? 'legacy';
    this.headers = options?.headers ?? (this.schema === 'production-2027' ? PRODUCTION_2027_HEADERS : SHEET_HEADERS);
    this.actualHeaders = [...this.headers];
  }

  async readHeaders(): Promise<string[]> {
    return [...this.actualHeaders];
  }

  async writeHeaderCell(columnLetter: string, value: string): Promise<void> {
    if (!/^[A-Z]{1,3}$/.test(columnLetter)) throw new Error('INVALID_COLUMN_LETTER');
    let index = 0;
    for (const ch of columnLetter) index = index * 26 + (ch.charCodeAt(0) - 64);
    const zeroBased = index - 1;
    while (this.actualHeaders.length <= zeroBased) this.actualHeaders.push('');
    this.actualHeaders[zeroBased] = value;
  }

  async clearRow(rowNumber: number): Promise<void> {
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 2) throw new Error('INVALID_ROW_NUMBER');
    this.rows.delete(rowNumber);
  }

  async listPassports(): Promise<Array<{ rowNumber: number; passport: string }>> {
    const out: Array<{ rowNumber: number; passport: string }> = [];
    for (const [rowNumber, row] of this.rows.entries()) {
      const cell = row.get(PRODUCTION_2027_PASSPORT_HEADER) ?? row.get('Student ID (passport number)');
      if (cell && cell.trim() !== '') {
        out.push({ rowNumber, passport: normalizePassportNumber(cell) });
      }
    }
    return out.sort((a, b) => a.rowNumber - b.rowNumber);
  }

  async readRow(rowNumber: number): Promise<Map<string, string> | null> {
    return this.rows.get(rowNumber) ?? null;
  }

  async updateCells(rowNumber: number, values: Readonly<Record<string, string>>): Promise<void> {
    if (this.failWrite) throw new Error('SHEETS_WRITE_FAILED');
    const unknown = Object.keys(values).filter((key) => !this.headers.includes(key));
    if (unknown.length > 0) throw new Error('HEADER_CONTRACT_MISMATCH');
    const row = this.rows.get(rowNumber) ?? new Map<string, string>();
    for (const [key, value] of Object.entries(values)) row.set(key, value);
    this.rows.set(rowNumber, row);
  }

  async readBack(rowNumber: number, key: string): Promise<string | null> {
    return this.rows.get(rowNumber)?.get(key) ?? null;
  }

  async findRowByUuid(studentUuid: string): Promise<number | null> {
    for (const [rowNumber, row] of this.rows.entries()) {
      if (row.get('Student UUID') === studentUuid) return rowNumber;
    }
    return null;
  }

  async findRowByPassport(normalizedPassport: string): Promise<number | null> {
    if (!normalizedPassport) return null;
    const matches: number[] = [];
    for (const [rowNumber, row] of this.rows.entries()) {
      const cell = row.get(PRODUCTION_2027_PASSPORT_HEADER) ?? row.get('Student ID (passport number)');
      if (cell && normalizePassportNumber(cell) === normalizedPassport) {
        matches.push(rowNumber);
      }
    }
    if (matches.length > 1) throw new Error('DUPLICATE_PASSPORT_ROW_IN_SHEET');
    return matches[0] ?? null;
  }

  async nextAvailableRow(): Promise<number> {
    let lastRow = 1;
    for (const rowNumber of this.rows.keys()) {
      if (rowNumber > lastRow) lastRow = rowNumber;
    }
    return Math.max(2, lastRow + 1);
  }
}
