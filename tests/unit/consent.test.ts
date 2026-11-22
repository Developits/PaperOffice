import { describe, expect, it } from 'vitest';
import { sensitiveIntakeAllowed } from '../../src/conversation/consent.js';

describe('sensitive media intake decision', () => {
  it('requires the provider gate, valid consent and a privacy acknowledgement together', () => {
    expect(sensitiveIntakeAllowed({
      featureEnabled: true, consentValid: true, privacyAcked: true,
    })).toBe(true);
    for (const input of [
      { featureEnabled: false, consentValid: true, privacyAcked: true },
      { featureEnabled: true, consentValid: false, privacyAcked: true },
      { featureEnabled: true, consentValid: true, privacyAcked: false },
    ]) {
      expect(sensitiveIntakeAllowed(input)).toBe(false);
    }
  });
});
