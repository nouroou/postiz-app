import { parse } from 'tldts';

export function getCookieUrlFromDomain(domain: string) {
  const url = parse(domain);
  return url.domain! ? '.' + url.domain! : url.hostname!;
}

/**
 * Cookie settings shared by every authentication and organization cookie.
 * Leaving COOKIE_DOMAIN blank intentionally creates a host-only cookie.
 */
export function getAuthCookieOptions(cookieDomain = process.env.COOKIE_DOMAIN) {
  const domain = cookieDomain?.trim();
  const options = {
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'none' as const,
  };

  if (!domain) {
    return options;
  }

  const normalizedDomain = domain.replace(/^\./, '').toLowerCase();
  const parsed = parse(normalizedDomain);
  const validDomain =
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(
      normalizedDomain
    ) && parsed.hostname === normalizedDomain;

  if (!validDomain) {
    throw new Error(
      'COOKIE_DOMAIN must be a domain name, optionally prefixed with a dot'
    );
  }

  return { ...options, domain: normalizedDomain };
}
