import { jwtVerify, SignJWT } from 'jose';
import { env } from '@/env.mjs';
import { roleAllows, type SiteAuthzFields, siteRole } from '@/lib/site-authz';
import { normalizeHost } from '@/lib/site-host';

/**
 * Site-scoped owner session (flowershow-1pr.15, spike 1pr.12).
 *
 * The account session cookie lives on `.flowershow.app` and never reaches
 * `*.flowershow.me` or custom domains. Instead the owner goes through a
 * redirect handshake (site host -> cloud host -> site host, see
 * `lib/site-owner-code.ts`) and the site host sets its own cookie: a JWT that
 * says "user U signed in to site S on host H". Every account can hold one: it
 * is identity only, and every consumer derives the role per request (never from
 * the token). It is host-only, HttpOnly, and signed with a per-site key that is
 * domain-separated from the password-gate cookie key.
 *
 * Edge-safe (used by middleware): no Prisma here.
 */

// Defined in a jose-free module so client components can import it too.
export { SITE_PATHS } from '@/lib/site-paths';

/** The original owner-only paths; they route exactly like `SITE_PATHS`. */
export const OWNER_PATHS = {
  signin: '/_flowershow/owner/signin',
  callback: '/_flowershow/owner/callback',
  me: '/_flowershow/owner/me',
  signout: '/_flowershow/owner/signout',
} as const;

export const OWNER_COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

/**
 * Sign-in state: `signin` sets a random value in this cookie on the starting
 * host and sends it through authorize; `callback` only accepts a code whose
 * `state` matches the cookie, so a callback link opened in a browser that did
 * not start the flow (login CSRF, session fixation) sets nothing: it only starts
 * sign-in again (see RETRY_STATE_PREFIX).
 */
export const STATE_COOKIE_MAX_AGE = 600; // 10 minutes
export const STATE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Starts the state of a flow that `callback` itself restarted (`signin?retry=1`)
 * because the first had no matching state cookie, e.g. an email sign-in link
 * opened late or in another browser. It survives the trip through the cloud
 * host, so a second failure (cookies blocked) stops instead of looping. Not a
 * secret and not trusted: it only picks between a restart and an error page.
 */
export const RETRY_STATE_PREFIX = 'retry-';

function isSecureEnv() {
  return (
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview'
  );
}

/**
 * `__Host-` makes the browser enforce Secure, Path=/ and no Domain attribute,
 * so the cookie can never be widened to sibling hosts (other users' sites on
 * `*.flowershow.me`). Plain http dev can't set `__Host-` cookies.
 */
export function ownerCookieName() {
  return isSecureEnv() ? '__Host-fs_site_owner' : 'fs_site_owner';
}

/** Attributes for setting (and, with maxAge 0, clearing) the owner cookie. Never a Domain. */
export function ownerCookieAttributes(maxAge = OWNER_COOKIE_MAX_AGE) {
  return {
    httpOnly: true,
    secure: isSecureEnv(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

/** Host-only like the owner cookie (`__Host-` when secure). */
export function stateCookieName() {
  return isSecureEnv() ? '__Host-fs_site_state' : 'fs_site_state';
}

/** Attributes for setting (and, with maxAge 0, clearing) the state cookie. Never a Domain. */
export function stateCookieAttributes(maxAge = STATE_COOKIE_MAX_AGE) {
  return {
    httpOnly: true as const,
    secure: isSecureEnv(),
    sameSite: 'lax' as const,
    path: '/' as const,
    maxAge,
  };
}

const AUDIENCE_PREFIX = 'site-owner:';

/**
 * Per-site signing key. Domain-separated from `siteKeyBytes` (the password
 * gate), so a visitor's password cookie can never pass as an owner cookie.
 */
async function ownerKeyBytes(siteId: string) {
  const material = new TextEncoder().encode(
    `${env.SITE_ACCESS_JWT_SECRET}:site-owner:v1:${siteId}`,
  );
  return new Uint8Array(await crypto.subtle.digest('SHA-256', material));
}

export async function signOwnerToken(input: {
  siteId: string;
  userId: string;
  host: string;
}): Promise<string> {
  return new SignJWT({ host: normalizeHost(input.host) })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.userId)
    .setAudience(`${AUDIENCE_PREFIX}${input.siteId}`)
    .setIssuedAt()
    .setExpirationTime(`${OWNER_COOKIE_MAX_AGE}s`)
    .sign(await ownerKeyBytes(input.siteId));
}

/**
 * The user id in a valid owner token for this site on this host, else null.
 * Callers must still check the user currently owns the site.
 */
export async function verifyOwnerToken(
  token: string,
  expected: { siteId: string; host: string },
): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(
      token,
      await ownerKeyBytes(expected.siteId),
      {
        algorithms: ['HS256'],
        audience: `${AUDIENCE_PREFIX}${expected.siteId}`,
      },
    );
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    const host = normalizeHost(expected.host);
    if (!host || payload.host !== host) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

function readCookie(headers: Headers, name: string): string | null {
  for (const part of (headers.get('cookie') ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return value.join('=') || null;
  }
  return null;
}

/** The owner cookie's value from a Cookie header. */
export function readOwnerCookie(headers: Headers): string | null {
  return readCookie(headers, ownerCookieName());
}

/** The sign-in state cookie's value from a Cookie header. */
export function readStateCookie(headers: Headers): string | null {
  return readCookie(headers, stateCookieName());
}

/**
 * The user id in the request's owner cookie if it is valid for this site and
 * host and that user's role allows `need` right now: `'publish'` (the default:
 * owner, admin or editor, e.g. annotation moderation) or `'admin'` (owner or
 * admin, e.g. site settings). A lapsed plan allows nothing. The cookie is
 * verified first; only then is `loadSite` called with the cookie's user id, so
 * it can filter `members` to that user (`siteAuthzSelect`). Transferring the
 * site, removing a member, demoting them or a lapsed plan therefore revokes old
 * cookies on the next request.
 */
export async function getSiteManagerFromRequest(
  request: Request,
  siteId: string,
  loadSite: (userId: string) => Promise<SiteAuthzFields | null>,
  need: 'publish' | 'admin' = 'publish',
): Promise<string | null> {
  const token = readOwnerCookie(request.headers);
  if (!token) return null;
  const userId = await verifyOwnerToken(token, {
    siteId,
    host: request.headers.get('host') ?? '',
  });
  if (!userId) return null;
  const site = await loadSite(userId);
  return roleAllows(siteRole(userId, site), need) ? userId : null;
}

/**
 * True when a state-changing request comes from a page on the request's own
 * host. The owner cookie is SameSite=Lax, and sibling `*.flowershow.me` sites
 * are "same-site", so SameSite alone doesn't stop another user's site from
 * posting with it; browsers always send Origin on cross-origin POSTs.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return (
      normalizeHost(new URL(origin).host) ===
      normalizeHost(request.headers.get('host'))
    );
  } catch {
    return false;
  }
}

export { safeReturnPath } from './safe-return-path';
