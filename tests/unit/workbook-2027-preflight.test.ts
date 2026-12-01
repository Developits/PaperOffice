import { describe, expect, it } from 'vitest';
import { MockSheetsAdapter } from '../../src/adapters/google.mock.js';
import { SheetsRestAdapter } from '../../src/adapters/sheets-rest.js';
import { PRODUCTION_2027_HEADERS } from '../../src/domain/workbook-2027.js';
import { preflightWorkbook2027 } from '../../src/runtime/workbook-2027-preflight.js';

describe('workbook-2027 preflight', () => {
  it('reports READY when all 73 headers match and no duplicate passports exist', async () => {
    const sheets = new MockSheetsAdapter({ schema: 'production-2027' });
    await sheets.updateCells(2, { 'Passport Number': 'leg001' });
    const report = await preflightWorkbook2027(sheets);
    expect(report.status).toBe('READY');
    expect(report.headerDiffs).toHaveLength(0);
    expect(report.legacyRowCount).toBe(1);
    expect(report.duplicateGroupsCount).toBe(0);
    expect(report.nextAvailableRow).toBe(3);
  });

  it('detects MISSING_BU_COLUMN_ONLY and initializes BU1 only when requested', async () => {
    const sheets = new MockSheetsAdapter({ schema: 'production-2027' });
    sheets.actualHeaders = [...PRODUCTION_2027_HEADERS.slice(0, 72)];

    const dry = await preflightWorkbook2027(sheets, { initBuHeader: false });
    expect(dry.status).toBe('MISSING_BU_COLUMN_ONLY');
    expect((await sheets.readHeaders()).length).toBe(72);

    const initialized = await preflightWorkbook2027(sheets, { initBuHeader: true });
    expect(initialized.status).toBe('INITIALIZED_BU_HEADER');
    expect(initialized.headerDiffs).toHaveLength(0);
    expect((await sheets.readHeaders())[72]).toBe('Missing Documents');
  });

  it('fails closed on HEADER_MISMATCH and reports duplicate passport row groups without raw passport numbers', async () => {
    const sheets = new MockSheetsAdapter({ schema: 'production-2027' });
    sheets.actualHeaders = [...PRODUCTION_2027_HEADERS];
    sheets.actualHeaders[10] = 'Wrong Passport Header';
    await sheets.updateCells(2, { 'Passport Number': 'dup123' });
    await sheets.updateCells(4, { 'Passport Number': 'DUP123' });

    const report = await preflightWorkbook2027(sheets, { initBuHeader: true });
    expect(report.status).toBe('HEADER_MISMATCH');
    expect(report.headerDiffs).toEqual([{ index: 10, expected: 'Passport Number', actual: 'Wrong Passport Header' }]);
    expect(report.duplicateGroupsCount).toBe(1);
    expect(report.duplicateRowGroups).toEqual([[2, 4]]);
    expect(JSON.stringify(report)).not.toContain('DUP123');
  });

  it('expands grid columnCount via appendDimension before writing BU1 when sheet has 72 columns', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.includes('fields=sheets.properties')) {
        return new Response(JSON.stringify({
          sheets: [{ properties: { sheetId: 0, title: 'Information', gridProperties: { columnCount: 72 } } }],
        }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    const sheets = new SheetsRestAdapter({
      baseUrl: 'https://sheets.googleapis.com/v4',
      spreadsheetId: 'sid',
      tab: 'Information',
      tokens: { getToken: async () => 'tok' },
      schema: 'production-2027',
    }, { fetchImpl, retries: 0 });

    await sheets.writeHeaderCell('BU', 'Missing Documents');
    expect(calls).toHaveLength(3);
    expect(calls[1]).toMatchObject({
      url: 'https://sheets.googleapis.com/v4/spreadsheets/sid:batchUpdate',
      method: 'POST',
      body: { requests: [{ appendDimension: { sheetId: 0, dimension: 'COLUMNS', length: 1 } }] },
    });
    expect(calls[2]).toMatchObject({
      url: 'https://sheets.googleapis.com/v4/spreadsheets/sid/values:batchUpdate',
      method: 'POST',
      body: { valueInputOption: 'RAW', data: [{ range: 'Information!BU1', values: [['Missing Documents']] }] },
    });
  });
});
