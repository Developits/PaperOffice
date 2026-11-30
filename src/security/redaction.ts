import { normalizePassportNumber } from './hmac.js';

export function maskPassport(raw: string): string {
  const value = normalizePassportNumber(raw);
  if (value.length <= 4) return '••••';
  return `••••${value.slice(-4)}`;
}

export function redactDigits(value: string): string {
  return value.replace(/[0-9]{6,}/g, '[REDACTED]');
}

export function redactSecrets(value: string): string {
  return value
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(authorization|x-api-key|x-admin-token|x-openwa-signature|x-hub-signature-256)\s*:\s*[^\s,;]+/gi, '$1: [REDACTED]')
    .replace(/([?&](?:hub\.)?(?:access_token|verify_token|api_key|token|secret|key)=)[^&\s]+/gi, '$1[REDACTED]');
}

export function redactError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactDigits(redactSecrets(message)).slice(0, 500);
}
