import type { SheetsPort } from '../adapters/google-port.js';
import {
  PRODUCTION_2027_HEADERS,
  PRODUCTION_2027_MISSING_DOCS_HEADER,
} from '../domain/workbook-2027.js';

export type WorkbookPreflightStatus =
  | 'READY'
  | 'MISSING_BU_COLUMN_ONLY'
  | 'INITIALIZED_BU_HEADER'
  | 'HEADER_MISMATCH';

export interface HeaderDiff {
  readonly index: number;
  readonly expected: string | null;
  readonly actual: string | null;
}

export interface WorkbookPreflightReport {
  readonly status: WorkbookPreflightStatus;
  readonly headerCount: number;
  readonly expectedHeaderCount: number;
  readonly headerDiffs: readonly HeaderDiff[];
  readonly legacyRowCount: number;
  readonly duplicateGroupsCount: number;
  readonly duplicateRowGroups: ReadonlyArray<readonly number[]>;
  readonly nextAvailableRow: number | null;
}

function diffHeaders(actual: readonly string[], expected: readonly string[]): HeaderDiff[] {
  const max = Math.max(actual.length, expected.length);
  const diffs: HeaderDiff[] = [];
  for (let i = 0; i < max; i += 1) {
    const exp = expected[i] ?? null;
    const act = actual[i] ?? null;
    if (exp !== act) {
      diffs.push({ index: i, expected: exp, actual: act });
    }
  }
  return diffs;
}

export async function preflightWorkbook2027(
  sheets: SheetsPort,
  options: { readonly initBuHeader?: boolean } = {},
): Promise<WorkbookPreflightReport> {
  if (!sheets.readHeaders) throw new Error('SHEETS_READ_HEADERS_UNSUPPORTED');
  let actual = await sheets.readHeaders();
  const base72 = PRODUCTION_2027_HEADERS.slice(0, 72);
  let status: WorkbookPreflightStatus;
  let diffs = diffHeaders(actual, PRODUCTION_2027_HEADERS);

  if (diffs.length === 0) {
    status = 'READY';
  } else {
    const baseDiffs = diffHeaders(actual.slice(0, 72), base72);
    const buValue = actual[72] ?? '';
    const extraTail = actual.slice(73).some((v) => v !== '');
    if (baseDiffs.length === 0 && buValue === '' && !extraTail) {
      if (options.initBuHeader === true) {
        if (!sheets.writeHeaderCell) throw new Error('SHEETS_WRITE_HEADER_UNSUPPORTED');
        await sheets.writeHeaderCell('BU', PRODUCTION_2027_MISSING_DOCS_HEADER);
        actual = await sheets.readHeaders();
        diffs = diffHeaders(actual, PRODUCTION_2027_HEADERS);
        status = diffs.length === 0 ? 'INITIALIZED_BU_HEADER' : 'HEADER_MISMATCH';
      } else {
        status = 'MISSING_BU_COLUMN_ONLY';
      }
    } else {
      status = 'HEADER_MISMATCH';
    }
  }

  const passports = sheets.listPassports ? await sheets.listPassports() : [];
  const byPassport = new Map<string, number[]>();
  for (const entry of passports) {
    const rows = byPassport.get(entry.passport) ?? [];
    rows.push(entry.rowNumber);
    byPassport.set(entry.passport, rows);
  }
  const duplicateRowGroups = [...byPassport.values()].filter((rows) => rows.length > 1);
  const nextAvailableRow = sheets.nextAvailableRow ? await sheets.nextAvailableRow() : null;

  return {
    status,
    headerCount: actual.length,
    expectedHeaderCount: PRODUCTION_2027_HEADERS.length,
    headerDiffs: diffs,
    legacyRowCount: passports.length,
    duplicateGroupsCount: duplicateRowGroups.length,
    duplicateRowGroups,
    nextAvailableRow,
  };
}
