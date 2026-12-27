import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '@/env.mjs';

// Re-export constants for backward compatibility
export {
  ANONYMOUS_TOKEN_KEY,
  ANONYMOUS_USER_ID,
  ANONYMOUS_USER_ID_KEY,
  ANONYMOUS_USERNAME,
  isValidAnonymousUserId,
} from './anonymous-user-constants';

/**
 * JWT secret for anonymous ownership tokens
 * In production, this should be a strong secret from environment variables
 */
const ANONYMOUS_JWT_SECRET = env.ANONYMOUS_JWT_SECRET;

/** Who an ownership token speaks for. */
export type AnonymousOwner = {
  anonymousUserId: string;
  /** The browser's ID before the server assigned IDs; its sites still count. */
  previousId?: string;
};

const OWNERSHIP_TOKEN_VERSION = 2;

/**
 * Generate an ownership token for an anonymous user
 * This token proves ownership of all sites created by this browser
 *
 * Design: One token per browser (stored in a cookie), reusable across all anonymous sites
 *
 * SERVER-SIDE ONLY
 */
export function generateOwnershipToken(owner: AnonymousOwner): string {
  return jwt.sign(
    {
      ...owner,
      type: 'anonymous_ownership',
      v: OWNERSHIP_TOKEN_VERSION,
    },
    ANONYMOUS_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '30d' }, // 30 days - longer since it's reusable
  );
}

type OwnershipPayload = AnonymousOwner & { type: string; v?: number };

function decodeOwnershipToken(token: string): OwnershipPayload | null {
  try {
    const decoded = jwt.verify(token, ANONYMOUS_JWT_SECRET, {
      algorithms: ['HS256'],
    }) as OwnershipPayload;
    return decoded.type === 'anonymous_ownership' ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * The browser IDs whose sites an ownership token covers; none if it isn't valid
 *
 * SERVER-SIDE ONLY
 */
export function verifyOwnershipToken(token: string): string[] {
  const owner = decodeOwnershipToken(token);
  if (!owner) return [];
  return [owner.anonymousUserId, owner.previousId].filter(
    (id): id is string => !!id,
  );
}

/**
 * The owner for a new site from a browser that sent `token` (if any). The ID is
 * kept from a current token. A token from before version 2 gets a new ID and
 * still covers the sites it covered.
 *
 * SERVER-SIDE ONLY
 */
export function resolveAnonymousOwner(token?: string): AnonymousOwner {
  const owner = token ? decodeOwnershipToken(token) : null;
  if (!owner) return { anonymousUserId: randomUUID() };
  if (owner.v === OWNERSHIP_TOKEN_VERSION) {
    const { anonymousUserId, previousId } = owner;
    return { anonymousUserId, ...(previousId && { previousId }) };
  }
  return { anonymousUserId: randomUUID(), previousId: owner.anonymousUserId };
}

/** What visitors get instead of the ID. Same as `sha256Hex` in the browser. */
export function hashAnonymousUserId(anonymousUserId: string): string {
  return createHash('sha256').update(anonymousUserId).digest('hex');
}

export const CLAIM_TOKEN_PREFIX = 'fs_claim_';

/**
 * Site-scoped claim token: proves the bearer may update (while anonymous) and
 * claim exactly one anonymous site. Safe to put in a URL, unlike the
 * browser-wide ownership token above. SERVER-SIDE ONLY.
 */
export function generateSiteClaimToken(
  siteId: string,
  anonymousUserId: string,
): string {
  const jwtToken = jwt.sign(
    { type: 'site_claim', siteId, anonymousUserId },
    ANONYMOUS_JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '7d' },
  );
  return `${CLAIM_TOKEN_PREFIX}${jwtToken}`;
}

/**
 * Verify a site claim token's signature and shape. JWT expiry is deliberately
 * ignored: the site's `expiresAt` in the database is the single source of
 * truth, so callers can tell an expired site (410) from a bad token (401).
 */
export function verifySiteClaimToken(
  token: string,
): { siteId: string; anonymousUserId: string } | null {
  if (!token.startsWith(CLAIM_TOKEN_PREFIX)) return null;
  try {
    const decoded = jwt.verify(
      token.slice(CLAIM_TOKEN_PREFIX.length),
      ANONYMOUS_JWT_SECRET,
      { algorithms: ['HS256'], ignoreExpiration: true },
    ) as {
      type?: string;
      siteId?: string;
      anonymousUserId?: string;
    };
    if (
      decoded.type !== 'site_claim' ||
      !decoded.siteId ||
      !decoded.anonymousUserId
    )
      return null;
    return { siteId: decoded.siteId, anonymousUserId: decoded.anonymousUserId };
  } catch {
    return null;
  }
}

export function buildClaimUrl(siteId: string, claimToken: string): string {
  const isSecure =
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
  const protocol = isSecure ? 'https' : 'http';
  // The token goes in the fragment so it never reaches server logs, proxies or
  // the login callbackUrl; the claim page reads it client-side.
  const query = new URLSearchParams({ siteId });
  const fragment = new URLSearchParams({ token: claimToken });
  return `${protocol}://${env.NEXT_PUBLIC_HOME_DOMAIN}/claim?${query}#${fragment}`;
}
