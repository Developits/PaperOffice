import { describe, expect, it } from 'vitest';
import { ACTIVE_OWNER_CODES, isActiveOwner, ownerForCode } from '../../src/domain/owners.js';

describe('owner whitelist', () => {
  it('contains only the two approved owner categories', () => {
    expect(ACTIVE_OWNER_CODES).toEqual(['Mukter', 'Own']);
  });

  it('accepts exact active codes and rejects everything else', () => {
    expect(isActiveOwner('Mukter')).toBe(true);
    expect(isActiveOwner('Own')).toBe(true);
    expect(isActiveOwner('mukter')).toBe(false);
    expect(isActiveOwner('Other')).toBe(false);
    expect(ownerForCode('Other')).toBeNull();
  });
});
