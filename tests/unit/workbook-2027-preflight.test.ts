import { describe, expect, it } from 'vitest';
import { MockSheetsAdapter } from '../../src/adapters/google.mock.js';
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
});
