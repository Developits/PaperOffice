import { createHmac, timingSafeEqual } from 'node:crypto';

export function hmacHex(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

export function hmacToken(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('base64url');
}

export function safeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// Minimal, documented normalisation: trim and uppercase only.
// Leading zeros are preserved and O/0 are never interchanged.
export function normalizePassportNumber(raw: string): string {
  return raw.trim().toUpperCase();
}

export function passportLookupHmac(key: Buffer, raw: string): string {
  return hmacHex(key, normalizePassportNumber(raw));
}

export function passportLookupHmacCandidates(keys: readonly Buffer[], raw: string): string[] {
  const normalized = normalizePassportNumber(raw);
  const seen = new Set<string>();
  for (const key of keys) {
    seen.add(hmacHex(key, normalized));
  }
  return [...seen];
}
