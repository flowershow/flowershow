import { randomBytes, timingSafeEqual } from 'crypto';
import { jwtVerify, SignJWT } from 'jose';
import { env } from '@/env.mjs';

/**
 * The `state` for a GitHub App install round trip.
 *
 * `github.getInstallationUrl` signs `{ userId, nonce }` into the state and puts
 * the same nonce in a host-only cookie on the cloud host. The callback accepts
 * the state only from the browser that holds the matching cookie, then clears
 * the cookie, so a state is short-lived, single-use and can't be replayed from
 * another browser (e.g. by sending a victim through the flow with an
 * attacker's state).
 */

const STATE_TTL_S = 15 * 60;

function isSecureEnv() {
  return (
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview'
  );
}

/**
 * `__Host-` makes the browser enforce Secure, Path=/ and no Domain, so other
 * `*.flowershow.app` hosts can't plant or overwrite it. Plain http dev can't
 * set `__Host-` cookies.
 */
export function installStateCookieName() {
  return isSecureEnv() ? '__Host-fs_gh_install' : 'fs_gh_install';
}

/** Attributes for setting (and, with maxAge 0, clearing) the cookie. Never a Domain. */
export function installStateCookieAttributes(maxAge = STATE_TTL_S) {
  return {
    httpOnly: true,
    secure: isSecureEnv(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

function secret() {
  return new TextEncoder().encode(env.NEXTAUTH_SECRET);
}

export async function createInstallState(
  userId: string,
): Promise<{ state: string; nonce: string }> {
  const nonce = randomBytes(32).toString('base64url');
  const state = await new SignJWT({ userId, nonce })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${STATE_TTL_S}s`)
    .sign(secret());
  return { state, nonce };
}

export type InstallStateResult =
  | { ok: true; userId: string }
  | { ok: false; reason: 'invalid_state' | 'nonce_mismatch' };

/** Verify the state and that `cookieNonce` (from this browser) matches it. */
export async function verifyInstallState(
  state: string,
  cookieNonce: string | undefined,
): Promise<InstallStateResult> {
  let userId: unknown;
  let nonce: unknown;
  try {
    const { payload } = await jwtVerify(state, secret(), {
      algorithms: ['HS256'],
      requiredClaims: ['exp'],
    });
    userId = payload.userId;
    nonce = payload.nonce;
  } catch {
    return { ok: false, reason: 'invalid_state' };
  }
  if (typeof userId !== 'string' || !userId || typeof nonce !== 'string') {
    return { ok: false, reason: 'invalid_state' };
  }
  if (!cookieNonce) return { ok: false, reason: 'nonce_mismatch' };
  const a = Buffer.from(nonce);
  const b = Buffer.from(cookieNonce);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'nonce_mismatch' };
  }
  return { ok: true, userId };
}
