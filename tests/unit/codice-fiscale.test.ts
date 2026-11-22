import { describe, expect, it } from 'vitest';
import { estimateCodiceFiscale } from '../../src/domain/codice-fiscale.js';
import { maskPreview } from '../../src/conversation/confirmation.js';

const valid = {
  givenName: 'Example', surname: 'Student', dateOfBirth: '2000-05-15',
  sex: 'M' as const, birthplaceCode: 'ROME',
};

describe('estimated Codice Fiscale', () => {
  it('is deterministic, clearly labelled unverified and never called official', () => {
    const first = estimateCodiceFiscale(valid);
    expect(first.status).toBe('ESTIMATED_UNVERIFIED');
    expect(first.code).toMatch(/^[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]$/);
    expect(estimateCodiceFiscale(valid).code).toBe(first.code);
    expect(JSON.stringify(first)).not.toMatch(/official|authoritative/i);
  });

  it('leaves the field blank with a reason when inputs are missing', () => {
    const result = estimateCodiceFiscale({ ...valid, birthplaceCode: 'ATLANTIS' });
    expect(result).toEqual({ code: null, status: 'BLANK', reason: 'MISSING_OR_UNVERIFIED_INPUTS' });
  });

  it('masks full identifiers in confirmation previews', () => {
    expect(maskPreview({ passport_number: 'A0000001', full_name: 'Example Student' })).toEqual({
      passport_number: '••••0001', full_name: 'Example Student',
    });
  });
});
