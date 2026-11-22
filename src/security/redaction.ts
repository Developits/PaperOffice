import { normalizePassportNumber } from './hmac.js';

export function maskPassport(raw: string): string {
  const value = normalizePassportNumber(raw);
  if (value.length <= 4) return '••••';
  return `••••${value.slice(-4)}`;
}

export function redactDigits(value: string): string {
  return value.replace(/[0-9]{6,}/g, '[REDACTED]');
}

export function redactError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactDigits(message).slice(0, 500);
}
