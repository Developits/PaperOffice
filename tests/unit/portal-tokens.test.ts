import { describe, expect, it } from 'vitest';
import {
  ADMIN_COOKIE_NAME, buildAdminCookie, clearAdminCookie, parseCookieHeader,
  verifyAdminPassphrase, verifyCsrfOrigin,
} from '../../src/security/admin-session.js';

describe('admin-session security helpers', () => {
  it('verifies passphrase in constant time and fails closed on empty', () => {
    expect(verifyAdminPassphrase('secret-123', 'secret-123')).toBe(true);
    expect(verifyAdminPassphrase('wrong', 'secret-123')).toBe(false);
    expect(verifyAdminPassphrase('', '')).toBe(false);
    expect(verifyAdminPassphrase(undefined, 'secret-123')).toBe(false);
  });

  it('builds and parses HttpOnly cookies and verifies CSRF Origin', () => {
    const cookie = buildAdminCookie('tok_abc', { domain: '.example.com', secure: true, maxAgeSeconds: 3600 });
    expect(cookie).toContain(`${ADMIN_COOKIE_NAME}=tok_abc`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Domain=.example.com');
    expect(parseCookieHeader(`foo=1; ${ADMIN_COOKIE_NAME}=tok_abc`, ADMIN_COOKIE_NAME)).toBe('tok_abc');
    expect(clearAdminCookie({ secure: false })).toContain('Max-Age=0');
    expect(verifyCsrfOrigin('https://upload.example.com', 'https://upload.example.com/')).toBe(true);
    expect(verifyCsrfOrigin('https://evil.example.com', 'https://upload.example.com')).toBe(false);
  });
});
