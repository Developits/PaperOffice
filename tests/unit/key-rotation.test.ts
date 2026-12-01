import { describe, expect, it } from 'vitest';
import {
  decryptFieldWithKeyring,
  encryptField,
  rotateFieldEnvelope,
} from '../../src/security/encryption.js';
import { passportLookupHmac, passportLookupHmacCandidates } from '../../src/security/hmac.js';

describe('key rotation primitives', () => {
  it('decrypts and rotates versioned field envelopes without losing plaintext', () => {
    const k1 = Buffer.alloc(32, 1);
    const k2 = Buffer.alloc(32, 2);
    const keyring = { 1: k1, 2: k2 };

    const v1 = encryptField('Synthetic Student', k1, 1);
    expect(decryptFieldWithKeyring(v1, keyring)).toEqual({ plaintext: 'Synthetic Student', keyVersion: 1 });

    const rotated = rotateFieldEnvelope(v1, keyring, 2);
    expect(rotated.rotated).toBe(true);
    expect(decryptFieldWithKeyring(rotated.envelope, keyring)).toEqual({ plaintext: 'Synthetic Student', keyVersion: 2 });

    const noop = rotateFieldEnvelope(rotated.envelope, keyring, 2);
    expect(noop.rotated).toBe(false);
    expect(noop.envelope).toBe(rotated.envelope);

    expect(() => decryptFieldWithKeyring(rotated.envelope, { 1: k1 })).toThrow('FIELD_KEY_VERSION_UNKNOWN');
  });

  it('derives deduplicated passport HMAC candidates across rotating keys', () => {
    const k1 = Buffer.alloc(32, 3);
    const k2 = Buffer.alloc(32, 4);
    const candidates = passportLookupHmacCandidates([k2, k1, k2], ' 00123ab ');
    expect(candidates).toHaveLength(2);
    expect(candidates).toContain(passportLookupHmac(k1, '00123AB'));
    expect(candidates).toContain(passportLookupHmac(k2, '00123AB'));
  });
});
