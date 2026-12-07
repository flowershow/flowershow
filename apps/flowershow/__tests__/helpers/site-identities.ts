import { SignJWT } from 'jose';
import { SITE_ACCESS_COOKIE_NAME } from '@/lib/const';
import type { SiteRole } from '@/lib/site-authz';
import { siteKeyBytes } from '@/lib/site-hmac-key';

// Test helpers for "who is reading a site". They need the node test
// environment (`// @vitest-environment node`): jose rejects jsdom's Uint8Array.

/**
 * A validly signed visitor-password cookie (`site_access_<siteId>=<jwt>`), as
 * `POST /api/sites/id/:siteId/login` would set it.
 */
export async function visitorCookie(
  siteId = 'site-1',
  tokenVersion = 1,
): Promise<string> {
  const secret = await siteKeyBytes(siteId, tokenVersion);
  const token = await new SignJWT({ sid: siteId, ver: tokenVersion })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(siteId)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
  return `${SITE_ACCESS_COOKIE_NAME(siteId)}=${token}`;
}

type Viewer = { userId: string; role: SiteRole | null } | null;

/**
 * Callers a MEMBERS site must refuse, as `[label, getSiteViewer result,
 * cookie header]`: no session; a lapsed member; a signed-in account that is
 * not a member; a holder of a valid visitor-password cookie for `siteId`.
 */
export async function refusedOnMembers(
  siteId = 'site-1',
  tokenVersion = 1,
): Promise<Array<[string, Viewer, string | undefined]>> {
  return [
    ['anonymous', null, undefined],
    ['lapsed member', { userId: 'lapsed-1', role: 'lapsed' }, undefined],
    ['uninvited signed-in user', { userId: 'stranger', role: null }, undefined],
    ['visitor-cookie holder', null, await visitorCookie(siteId, tokenVersion)],
  ];
}
