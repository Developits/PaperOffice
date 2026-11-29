import { requestJson, type RetryOptions } from './http.js';
import type { TokenProvider } from './google-auth.js';
import type { SheetsPort } from './google-port.js';
import { SHEET_HEADERS } from './google.mock.js';
import { headerColumnLetter } from '../domain/sheet-mapping.js';

export interface SheetsConfig {
  readonly baseUrl: string;
  readonly spreadsheetId: string;
  readonly tab: string;
  readonly tokens: TokenProvider;
  readonly timeoutMs?: number;
}

interface ValuesResponse { values?: string[][] }

// Sheets v4 via REST. Validates header contract, writes targeted changed cells via
// values:batchUpdate with RAW input (never blind append, never clobbering untouched cells).
export class SheetsRestAdapter implements SheetsPort {
  readonly headers: readonly string[] = SHEET_HEADERS;

  constructor(private readonly config: SheetsConfig, private readonly options: RetryOptions = {}) {}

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

  async validateHeaders(): Promise<void> {
    const response = await requestJson<ValuesResponse>({
      url: `${this.config.baseUrl}/spreadsheets/${encodeURIComponent(this.config.spreadsheetId)}/values/${this.range('1:1')}`,
      method: 'GET',
      headers: await this.headersWithAuth(),
      timeoutMs: this.config.timeoutMs,
    }, this.options);
    const actual = response.body.values?.[0] ?? [];
    if (actual.join('\u0000') !== [...SHEET_HEADERS].join('\u0000')) {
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
    SHEET_HEADERS.forEach((header, index) => {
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
      const col = headerColumnLetter(header, SHEET_HEADERS);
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
}
