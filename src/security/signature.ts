import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (appSecret.trim().length === 0 || appSecret.trim() === 'replace_me') return false;
  if (signatureHeader === undefined || !signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice('sha256='.length);
  const provided = Buffer.from(providedHex, 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  if (provided.length !== expected.length || providedHex.length !== expected.length * 2) return false;
  return timingSafeEqual(provided, expected);
}
