import { describe, expect, it } from 'vitest';
import { getAuthCookieOptions } from './subdomain.management';

describe('getAuthCookieOptions', () => {
  it('creates host-only cookies when COOKIE_DOMAIN is empty', () => {
    expect(getAuthCookieOptions('')).toEqual({
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'none',
    });
  });

  it('uses a validated explicit COOKIE_DOMAIN', () => {
    expect(getAuthCookieOptions('.example.com')).toEqual({
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'none',
      domain: 'example.com',
    });
  });

  it('rejects invalid COOKIE_DOMAIN values', () => {
    expect(() => getAuthCookieOptions('https://example.com')).toThrow(
      'COOKIE_DOMAIN must be a domain name'
    );
  });
});
