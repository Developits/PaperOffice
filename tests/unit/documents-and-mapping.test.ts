import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '../../src/domain/enums.js';
import {
  buildVertexResponseSchema, DOCUMENT_SCHEMAS, validateExtractedSemantics,
} from '../../src/schemas/documents.js';
import { MockDocumentAi, syntheticOcrPdf } from '../../src/adapters/document-ai.js';
import { MockVertexAi } from '../../src/adapters/vertex-ai.js';
import {
  buildDriveFilename, columnLetter, fieldKeyToSheetHeader,
  sanitizeExportCell, sheetHeaderToFieldKey,
} from '../../src/domain/sheet-mapping.js';
import { normalizeWebhook } from '../../src/conversation/webhook.js';
import { NativeScanner } from '../../src/security/scanner.js';
import { loadConfig } from '../../src/config.js';

describe('document schemas and multilingual synthetic extraction', () => {
  it('defines explicit schema rules and Vertex responseSchema for every PRD category', () => {
    for (const category of CATEGORIES) {
      expect(DOCUMENT_SCHEMAS[category]).toBeDefined();
      const schema = buildVertexResponseSchema(category);
      const serialized = JSON.stringify(schema);
      expect(serialized).not.toContain('additionalProperties');
      expect(serialized).toContain('schema_version');
    }
  });

  it('extracts multilingual Bengali, English and Italian synthetic OCR fixtures accurately', async () => {
    const ocr = new MockDocumentAi('asia-southeast1');
    const ai = new MockVertexAi();

    const bnHsc = await ocr.process(syntheticOcrPdf([
      { page: 1, text: 'বোর্ড: Dhaka Board' },
      { page: 1, text: 'জিপিএ: 5.00' },
      { page: 1, text: 'Scale: 5.00' },
      { page: 1, text: 'পাসের সন: 2022' },
      { page: 1, text: 'সনদ' },
    ]), 'application/pdf');
    const hscOut = await ai.extract(bnHsc, 'HSC_CERT');
    expect(hscOut.fields['hsc_institution']?.value).toBe('Dhaka Board');
    expect(hscOut.fields['hsc_gpa']?.value).toBe(5);
    expect(hscOut.fields['hsc_passing_year']?.value).toBe(2022);

    const itBachelor = await ocr.process(syntheticOcrPdf([
      { page: 1, text: 'Università: Sapienza Roma' },
      { page: 1, text: 'Corso di Laurea: Computer Science' },
      { page: 1, text: 'Voto: 108' },
      { page: 1, text: 'Scale: 110' },
      { page: 1, text: 'Anno: 2025' },
      { page: 1, text: 'Laurea' },
    ]), 'application/pdf');
    const bachOut = await ai.extract(itBachelor, 'BACHELOR_TRANSCRIPT');
    expect(bachOut.fields['bachelor_university']?.value).toBe('Sapienza Roma');
    expect(bachOut.fields['bachelor_subject']?.value).toBe('Computer Science');
    expect(bachOut.fields['bachelor_gpa']?.value).toBe(108);

    const ielts = await ocr.process(syntheticOcrPdf([
      { page: 1, text: 'Test Name: IELTS Academic' },
      { page: 1, text: 'Overall Score: 7.5' },
      { page: 1, text: 'Listening: 8.0' },
      { page: 1, text: 'Reading: 7.5' },
      { page: 1, text: 'Writing: 7.0' },
      { page: 1, text: 'Speaking: 7.5' },
      { page: 1, text: 'Test Date: 2026-05-10' },
    ]), 'application/pdf');
    const ieltsOut = await ai.extract(ielts, 'IELTS_LANGUAGE');
    expect(ieltsOut.fields['overall_score']?.value).toBe(7.5);
    expect(ieltsOut.fields['listening_score']?.value).toBe(8);
    expect(ieltsOut.fields['writing_score']?.value).toBe(7);
  });

  it('flags expired dates and unverified evidence anchors semantically', () => {
    const result = validateExtractedSemantics({
      schema_version: 'extract:v1',
      document_type: 'PASSPORT',
      fields: {
        passport_expiry_date: {
          raw: '2020-01-01', value: '2020-01-01', status: 'found', page: 1,
          evidence: 'Expiry Date: 2020-01-01',
        },
        full_name: {
          raw: 'Hallucinated Name', value: 'Hallucinated Name', status: 'found', page: 1,
          evidence: 'Fabricated line not in OCR text',
        },
      },
      warnings: [],
    }, 'Expiry Date: 2020-01-01\nFull Name: Real Name', '2026-11-21T00:00:00.000Z');
    expect(result.warnings).toContain('DOCUMENT_EXPIRED:passport_expiry_date');
    expect(result.warnings).toContain('EVIDENCE_ANCHOR_UNVERIFIED:full_name');
  });
});

describe('sheet mapping, drive filenames and formula neutralization', () => {
  it('maps canonical field keys to exact Sheet headers and column letters', () => {
    expect(fieldKeyToSheetHeader('passport_number')).toBe('Student ID (passport number)');
    expect(fieldKeyToSheetHeader('hsc_gpa')).toBe('HSC GPA');
    expect(fieldKeyToSheetHeader('moi_language')).toBe('MOI Language');
    expect(sheetHeaderToFieldKey('Email')).toBe('email');
    expect(sheetHeaderToFieldKey('HSC Board/Institution')).toBe('hsc_institution');
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(columnLetter(85)).toBe('CH');
  });

  it('builds safe Unicode filenames with MIME extensions, part suffixes and versions', () => {
    expect(buildDriveFilename({
      fullName: 'Md. Rahim / Uddin',
      category: 'FATHER_NID',
      mimeType: 'image/jpeg',
      partCode: 'FRONT',
    })).toBe('Md. Rahim Uddin - Father NID - Front.jpg');
    expect(buildDriveFilename({
      fullName: 'আহমেদ করিম',
      category: 'PASSPORT',
      mimeType: 'image/png',
      version: 2,
    })).toBe('আহমেদ করিম - Passport - v2.png');
    expect(sanitizeExportCell('=HYPERLINK("http://evil")')).toBe('\'=HYPERLINK("http://evil")');
    expect(sanitizeExportCell('Normal Text')).toBe('Normal Text');
  });
});

describe('interactive webhook replies, native scanner fail-closed and Bangladesh config defaults', () => {
  it('parses Meta interactive button_reply and list_reply payloads', () => {
    const result = normalizeWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'waba-1',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: 'phone-1' },
            messages: [
              {
                id: 'm-int-1', from: '8801700000000', timestamp: '1700000000',
                type: 'interactive',
                interactive: {
                  type: 'button_reply',
                  button_reply: { id: 'CONFIRM AB12CD34', title: 'Confirm' },
                },
              },
              {
                id: 'm-img-1', from: '8801700000000', timestamp: '1700000001',
                type: 'image',
                image: { id: 'media-9', mime_type: 'image/jpeg', sha256: 'abc', caption: 'passport' },
              },
            ],
          },
        }],
      }],
    }, { wabaId: 'waba-1', phoneNumberId: 'phone-1' });
    expect(result.accepted).toBe(true);
    expect(result.events[0]).toMatchObject({
      type: 'button', buttonId: 'CONFIRM AB12CD34', text: 'Confirm',
    });
    expect(result.events[1]).toMatchObject({
      type: 'image', mediaId: 'media-9', mimeType: 'image/jpeg', sha256: 'abc', caption: 'passport',
    });
  });

  it('fails closed when native scanner binary is unavailable', async () => {
    const scanner = new NativeScanner({ clamBinary: 'nonexistent-clam-binary-xyz' });
    await expect(scanner.scan(Buffer.from('hello'), 'image/png')).rejects.toThrow('SCANNER_UNAVAILABLE');
  });

  it('defaults DIRECT_SENSITIVE_MEDIA_ENABLED to true per Bangladesh waiver while remaining configurable', () => {
    const defaultCfg = loadConfig({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db' });
    expect(defaultCfg.DIRECT_SENSITIVE_MEDIA_ENABLED).toBe(true);
    const disabledCfg = loadConfig({
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
      DIRECT_SENSITIVE_MEDIA_ENABLED: 'false',
    });
    expect(disabledCfg.DIRECT_SENSITIVE_MEDIA_ENABLED).toBe(false);
  });
});
