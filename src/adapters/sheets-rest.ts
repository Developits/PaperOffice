import { requestJson, type RetryOptions } from './http.js';
import type { TokenProvider } from './google-auth.js';
import type { SheetsPort } from './google-port.js';
import { SHEET_HEADERS } from './google.mock.js';
import { headerColumnLetter } from '../domain/sheet-mapping.js';
import {
  PRODUCTION_2027_HEADERS,
  PRODUCTION_2027_PASSPORT_HEADER,
  type WorkbookSchema,
} from '../domain/workbook-2027.js';
import { normalizePassportNumber } from '../security/hmac.js';

export interface SheetsConfig {
  readonly baseUrl: string;
  readonly spreadsheetId: string;
  readonly tab: string;
  readonly tokens: TokenProvider;
  readonly timeoutMs?: number;
  readonly schema?: WorkbookSchema;
  readonly headers?: readonly string[];
}

interface ValuesResponse { values?: string[][] }

// Sheets v4 via REST. Validates header contract, writes targeted changed cells via
// values:batchUpdate with RAW input (never blind append, never clobbering untouched cells).
export class SheetsRestAdapter implements SheetsPort {
  readonly schema: WorkbookSchema;
  readonly headers: readonly string[];

  constructor(private readonly config: SheetsConfig, private readonly options: RetryOptions = {}) {
    this.schema = config.schema ?? 'legacy';
    this.headers = config.headers ?? (this.schema === 'production-2027' ? PRODUCTION_2027_HEADERS : SHEET_HEADERS);
  }

  private async headersWithAuth(): Promise<Record<string, string>> {
    return { authorization: `Bearer ${await this.config.tokens.getToken()}` };
  }

  private range(rangeSpec: string): string {
    return `${encodeURIComponent(this.tabTitle)}!${rangeSpec}`;
  }

  private get tabTitle(): string {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(this.config.tab)
      ? this.config.tab : `'${this.config.tab.replace(/'/g, "''")}'`;
  }

  async readHeaders(): Promise<string[]> {
    const response = await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range('1:1')}`,
      method: 'GET',
      headers: await this.headersWithAuth(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    return response.body.values?.[0] ?? [];
  }

  async writeHeaderCell(columnLetter: string, value: string): Promise<void> {
    if (!/^[A-Z]{1,3}$/.test(columnLetter)) throw new Error('INVALID_COLUMN_LETTER');
    let colIndex = 0;
    for (const ch of columnLetter) colIndex = colIndex * 26 + (ch.charCodeAt(0) - 64);

    const authHeaders = await this.headersWithAuth();
    const meta = await requestJson<{
      sheets?: Array<{
        properties?: { sheetId?: number; title?: string; gridProperties?: { columnCount?: number } };
      }>;
    }>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}?fields=sheets.properties(sheetId,title,gridProperties)`,
      method: 'GET',
      headers: authHeaders,
      timeoutMs: this.config.timeoutMs,
    }, this.options);

    const sheet = meta.body.sheets?.find((s) => s.properties?.title === this.config.tab)?.properties;
    if (sheet?.sheetId === undefined) throw new Error('SHEET_TAB_NOT_FOUND');
    const currentCount = sheet.gridProperties?.columnCount ?? 0;
    if (currentCount < colIndex) {
      await requestJson<Record<string, unknown>>({
        url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}:batchUpdate`,
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          requests: [{
            appendDimension: {
              sheetId: sheet.sheetId,
              dimension: 'COLUMNS',
              length: colIndex - currentCount,
            },
          }],
        }),
        timeoutMs: this.config.timeoutMs,
      }, this.options);
    }

    await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values:batchUpdate`,
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: [{ range: `${this.tabTitle}!${columnLetter}1`, values: [[value]] }],
      }),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
  }

  async clearRow(rowNumber: number): Promise<void> {
    if (!Number.isSafeInteger(rowNumber) || rowNumber < 2) throw new Error('INVALID_ROW_NUMBER');
    await requestJson<Record<string, unknown>>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range(`${rowNumber}:${rowNumber}`)}:clear`,
      method: 'POST',
      headers: { 'content-type': 'application/json', ...await this.headersWithAuth() },
      body: '{}',
      timeoutMs: this.config.timeoutMs,
    }, this.options);
  }

  async listPassports(): Promise<Array<{ rowNumber: number; passport: string }>> {
    const col = headerColumnLetter(PRODUCTION_2027_PASSPORT_HEADER, this.headers)
      ?? headerColumnLetter('Student ID (passport number)', this.headers);
    if (col === null) return [];
    const response = await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range(`${col}2:${col}`)}`,
      method: 'GET',
      headers: await this.headersWithAuth(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const rows = response.body.values ?? [];
    const out: Array<{ rowNumber: number; passport: string }> = [];
    for (let i = 0; i < rows.length; i += 1) {
      const cell = rows[i]?.[0];
      if (cell && cell.trim() !== '') {
        out.push({ rowNumber: i + 2, passport: normalizePassportNumber(cell) });
      }
    }
    return out;
  }

  async validateHeaders(): Promise<void> {
    const actual = await this.readHeaders();
    if (actual.join('\u0000') !== [...this.headers].join('\u0000')) {
      throw new Error('HEADER_CONTRACT_MISMATCH');
    }
  }

  async readRow(rowNumber: number): Promise<Map<string, string> | null> {
    const response = await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range(`${rowNumber}:${rowNumber}`)}`,
      method: 'GET',
      headers: await this.headersWithAuth(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const values = response.body.values?.[0];
    if (values === undefined) return null;
    const row = new Map<string, string>();
    this.headers.forEach((header, index) => {
      const value = values[index];
      if (value !== undefined && value !== '') row.set(header, value);
    });
    return row;
  }

  async updateCells(rowNumber: number, values: Readonly<Record<string, string>>): Promise<void> {
    const entries = Object.entries(values);
    if (entries.length === 0) return;

    const data: Array<{ range: string; values: string[][] }> = [];
    for (const [header, value] of entries) {
      const col = headerColumnLetter(header, this.headers);
      if (col === null) throw new Error('HEADER_CONTRACT_MISMATCH');
      data.push({
        range: `${this.tabTitle}!${col}${rowNumber}`,
        values: [[value]],
      });
    }

    await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values:batchUpdate`,
      method: 'POST',
      headers: { 'content-type': 'application/json', ...await this.headersWithAuth() },
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data,
      }),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
  }

  async readBack(rowNumber: number, key: string): Promise<string | null> {
    const row = await this.readRow(rowNumber);
    return row?.get(key) ?? null;
  }

  async findRowByUuid(studentUuid: string): Promise<number | null> {
    const response = await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range('A2:A')}`,
      method: 'GET',
      headers: await this.headersWithAuth(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const rows = response.body.values ?? [];
    for (let i = 0; i < rows.length; i += 1) {
      if (rows[i]?.[0] === studentUuid) return i + 2;
    }
    return null;
  }

  async findRowByPassport(normalizedPassport: string): Promise<number | null> {
    if (!normalizedPassport) return null;
    const col = headerColumnLetter(PRODUCTION_2027_PASSPORT_HEADER, this.headers)
      ?? headerColumnLetter('Student ID (passport number)', this.headers);
    if (col === null) return null;
    const response = await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range(`${col}2:${col}`)}`,
      method: 'GET',
      headers: await this.headersWithAuth(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const rows = response.body.values ?? [];
    const matches: number[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const cell = rows[i]?.[0];
      if (cell && normalizePassportNumber(cell) === normalizedPassport) {
        matches.push(i + 2);
      }
    }
    if (matches.length > 1) throw new Error('DUPLICATE_PASSPORT_ROW_IN_SHEET');
    return matches[0] ?? null;
  }

  async nextAvailableRow(): Promise<number> {
    const col = headerColumnLetter(PRODUCTION_2027_PASSPORT_HEADER, this.headers)
      ?? headerColumnLetter('Student ID (passport number)', this.headers);
    const headers = await this.headersWithAuth();
    const readCol = async (rangeSpec: string): Promise<string[][]> => {
      const res = await requestJson<ValuesResponse>({
        url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range(rangeSpec)}`,
        method: 'GET',
        headers,
        timeoutMs: this.config.timeoutMs,
      }, this.options);
      return res.body.values ?? [];
    };
    const [colA, colP] = await Promise.all([
      readCol('A2:A'),
      col ? readCol(`${col}2:${col}`) : Promise.resolve([]),
    ]);
    let lastRow = 1;
    for (const rows of [colA, colP]) {
      for (let i = 0; i < rows.length; i += 1) {
        if (rows[i]?.[0] !== undefined && rows[i]![0]!.trim() !== '') {
          lastRow = Math.max(lastRow, i + 2);
        }
      }
    }
    return Math.max(2, lastRow + 1);
  }
}
