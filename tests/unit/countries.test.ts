import { describe, expect, it } from 'vitest';
import { normalizeCountry, isInsideItaly } from '../../src/domain/countries.js';

describe('country normalisation', () => {
  it('fixes inside-Italy cases to ITA', () => {
    expect(normalizeCountry('Italy')).toEqual({ code: 'ITA', recognized: true });
    expect(isInsideItaly('italy')).toBe(true);
  });

  it('accepts alpha-2, alpha-3 and common aliases case-insensitively', () => {
    expect(normalizeCountry('bd')?.code).toBe('BGD');
    expect(normalizeCountry('BGD')?.code).toBe('BGD');
    expect(normalizeCountry('bangladesh')?.code).toBe('BGD');
    expect(normalizeCountry('United Kingdom')?.code).toBe('GBR');
  });

  it('returns unrecognised for unknown or absent country rather than guessing', () => {
    expect(normalizeCountry('Atlantis')).toEqual({ code: null, recognized: false });
    expect(normalizeCountry(null)).toEqual({ code: null, recognized: false });
    expect(isInsideItaly('Atlantis')).toBe(false);
  });

  it('only maps a stated country, never nationality, name or language', () => {
    // A Bengali-speaking student in Italy is still ITA for location rules.
    expect(normalizeCountry('Italy')?.code).toBe('ITA');
    expect(normalizeCountry('Bangla')).toEqual({ code: null, recognized: false });
  });
});
