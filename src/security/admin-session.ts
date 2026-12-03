import { timingSafeEqual } from 'node:crypto';

export const ADMIN_COOKIE_NAME = 'po_admin_session';

export interface CookieOptions {
  readonly domain?: string;
  readonly secure: boolean;
  readonly maxAgeSeconds: number;
}

export function verifyAdminPassphrase(supplied: string | undefined, expected: string): boolean {
  if (!expected || !supplied) return false;
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(supplied, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function buildAdminCookie(rawToken: string, opts: CookieOptions): string {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSeconds))}`,
  ];
  if (opts.domain && opts.domain.trim().length > 0) {
    parts.push(`Domain=${opts.domain.trim()}`);
  }
  if (opts.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function clearAdminCookie(opts: Omit<CookieOptions, 'maxAgeSeconds'>): string {
  return buildAdminCookie('', { ...opts, maxAgeSeconds: 0 });
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function verifyCsrfOrigin(originHeader: string | undefined, allowedOrigin: string): boolean {
  if (!originHeader || !allowedOrigin) return false;
  return originHeader.trim().replace(/\/+$/, '') === allowedOrigin.trim().replace(/\/+$/, '');
}
