import { describe, expect, it } from 'vitest';
import {
  PRODUCTION_2027_HEADERS,
  PRODUCTION_2027_STAFF_OWNED,
  formatLegalizationValue,
  formatMissingDocuments,
  mergePresentDocuments,
  projectProduction2027Row,
} from '../../src/domain/workbook-2027.js';
import { SheetsRestAdapter } from '../../src/adapters/sheets-rest.js';

describe('workbook-2027 domain & SheetsRestAdapter', () => {
  it('defines exact 73 headers matching Information (A..BT) plus Missing Documents (BU)', () => {
    expect(PRODUCTION_2027_HEADERS).toHaveLength(73);
    expect(PRODUCTION_2027_HEADERS[0]).toBe('Full name ');
    expect(PRODUCTION_2027_HEADERS[10]).toBe('Passport Number');
    expect(PRODUCTION_2027_HEADERS[65]).toBe('Drive path/ Drive URL');
    expect(PRODUCTION_2027_HEADERS[71]).toBe('Present Documents');
    expect(PRODUCTION_2027_HEADERS[72]).toBe('Missing Documents');
  });

  it('formats legalization values, merges Present Documents, and formats Missing Documents', () => {
    expect(formatLegalizationValue(true)).toBe('Apostilled');
    expect(formatLegalizationValue(false, 'MoFA Attested')).toBe('MoFA Attested');
    expect(formatLegalizationValue(false, 'Education Board Attested')).toBe('MoFA Attested');
    expect(formatLegalizationValue(false)).toBeUndefined();

    expect(mergePresentDocuments('passport, Computer Course Certificate', ['PASSPORT', 'HSC_CERT', 'HSC_APOSTILLE']))
      .toBe('passport, Computer Course Certificate, HSC certificate, HSC Apostille');

    expect(formatMissingDocuments(['HSC_TRANSCRIPT', 'SSC_CERT', 'HSC_TRANSCRIPT']))
      .toBe('HSC transcript, SSC certificate');
  });

  it('projects fields, degree, gender, min band score, and excludes all 9 staff-owned columns', () => {
    const row = projectProduction2027Row({
      fullName: 'SYNTHETIC STUDENT',
      degree: 'MASTER',
      folderUrl: 'https://drive.google.com/drive/folders/folder-123',
      fields: {
        passport_number: 'AB1234567',
        mobile_number: '+390000000000',
        sex: 'M',
        reading_score: '7.5',
        listening_score: '8.0',
        writing_score: '6.5',
        speaking_score: '7.0',
        hsc_gpa: '5.0',
        hsc_legalization: 'MoFA Attested',
      },
      savedCategories: ['PASSPORT', 'HSC_CERT', 'SSC_APOSTILLE'],
      missingMandatoryCategories: ['HSC_TRANSCRIPT'],
    });

    expect(row['Full name ']).toBe('SYNTHETIC STUDENT');
    expect(row['Target degree level']).toBe("Master's");
    expect(row['Gender']).toBe('Male');
    expect(row['Mobile number']).toBe('+390000000000');
    expect(row['Language certificate minimum band score ']).toBe('6.5');
    expect(row['12th grade legalization']).toBe('MoFA Attested');
    expect(row['10th grade legalization ']).toBe('Apostilled');
    expect(row['Present Documents']).toBe('passport, HSC certificate, SSC apostille');
    expect(row['Missing Documents']).toBe('HSC transcript');
    expect(row['Drive path/ Drive URL']).toBe('https://drive.google.com/drive/folders/folder-123');
    for (const staffCol of PRODUCTION_2027_STAFF_OWNED) {
      expect(row[staffCol]).toBeUndefined();
    }
  });

  it('supports findRowByPassport (unique & duplicate fail-closed) and nextAvailableRow on SheetsRestAdapter', async () => {
    const adapter = new SheetsRestAdapter({
      baseUrl: 'https://sheets.googleapis.com/v4',
      spreadsheetId: 'sheet-1',
      tab: 'Information',
      schema: 'production-2027',
      tokens: { getToken: async () => 'tok' },
    });
    expect(adapter.headers).toHaveLength(73);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('K2:K')) {
        return new Response(JSON.stringify({ values: [['A001'], ['ab002'], ['C003']] }), { status: 200 });
      }
      if (s.includes('A2:A')) {
        return new Response(JSON.stringify({ values: [['Name 1'], ['Name 2'], ['Name 3'], ['Name 4']] }), { status: 200 });
      }
      if (s.includes('1:1')) {
        return new Response(JSON.stringify({ values: [[...PRODUCTION_2027_HEADERS]] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    try {
      await adapter.validateHeaders();
      expect(await adapter.findRowByPassport('AB002')).toBe(3);
      expect(await adapter.findRowByPassport('MISSING')).toBeNull();
      expect(await adapter.nextAvailableRow()).toBe(6);

      globalThis.fetch = (async () => new Response(JSON.stringify({ values: [['AB002'], ['ab002']] }), { status: 200 })) as typeof fetch;
      await expect(adapter.findRowByPassport('AB002')).rejects.toThrow('DUPLICATE_PASSPORT_ROW_IN_SHEET');

      globalThis.fetch = (async () => new Response(JSON.stringify({ values: [PRODUCTION_2027_HEADERS.slice(0, 72)] }), { status: 200 })) as typeof fetch;
      await expect(adapter.validateHeaders()).rejects.toThrow('HEADER_CONTRACT_MISMATCH');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
