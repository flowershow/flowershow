// Two restricted modes, one rule: a reader gets in; only PASSWORD also admits the visitor cookie.
import { Prisma } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import { jwtVerify } from 'jose';

import { SITE_ACCESS_COOKIE_NAME } from '@/lib/const';
import { roleAllows } from '@/lib/site-authz';
import { siteKeyBytes } from '@/lib/site-hmac-key';
import { getSiteViewer, type SiteViewerCache } from '@/lib/site-viewer';

// Read access to a site's content: members (any role) on every restricted
// mode, plus the visitor-password cookie on PASSWORD sites.
type AccessCtx = {
  session: { user?: { id: string } } | null;
  headers: Headers;
  siteViewerCache?: SiteViewerCache;
};

// The minimal fields hasSiteAccess needs to decide access. Shared by every
// read path that must self-enforce the password gate — the tRPC lookup
// procedures and the /api/* route handlers alike.
export const siteAccessSelect = Prisma.validator<Prisma.SiteSelect>()({
  id: true,
  privacyMode: true,
  tokenVersion: true,
  userId: true,
});

// What a public read path needs from the Site row: the access fields plus the
// routing fields used to build the site's URL. Never select the whole row on a
// per-request path — it carries large JSONB columns (configJson, and the legacy
// GitHub `tree`), and these lookups run on every page view outside any data
// cache. Pulling full rows here drove Neon egress to ~6.5 TB/month
// (flowershow-9pyw).
export const siteGateSelect = Prisma.validator<Prisma.SiteSelect>()({
  ...siteAccessSelect,
  customDomain: true,
  subdomain: true,
  projectName: true,
  user: { select: { username: true } },
});

/**
 * Returns true when the caller may read the site. Public sites pass. On a
 * restricted site a reader of any role passes (owner, admin, editor,
 * commenter, viewer; never lapsed), resolved by `getSiteViewer`; on a PASSWORD
 * site a valid visitor cookie also passes. Unknown modes behave like
 * members-only. Never throws — use this when you need to branch on access
 * (e.g. narrowing a response); see {@link assertSiteAccess} for the throwing
 * variant.
 */
export async function hasSiteAccess(
  site: { privacyMode: string; tokenVersion: number; userId: string } | null,
  siteId: string,
  ctx: AccessCtx,
): Promise<boolean> {
  if (!site || site.privacyMode === 'PUBLIC') return true;

  // A failed role lookup (e.g. a database error) counts as no viewer, so this
  // stays non-throwing and fails closed.
  let viewer: Awaited<ReturnType<typeof getSiteViewer>> = null;
  try {
    viewer = await getSiteViewer(siteId, ctx.headers, {
      session: ctx.session,
      cache: ctx.siteViewerCache,
    });
  } catch {
    viewer = null;
  }
  if (roleAllows(viewer?.role, 'read')) return true;

  // The visitor cookie admits on the password gate only. This is the file's
  // one 'PASSWORD' literal; use isRestricted for "is this site not public?".
  if (site.privacyMode !== 'PASSWORD') return false;

  const cookieHeader = ctx.headers.get('cookie') ?? '';
  const cookieName = SITE_ACCESS_COOKIE_NAME(siteId);
  let token: string | undefined;
  for (const part of cookieHeader.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k?.trim() === cookieName) {
      token = v.join('=');
      break;
    }
  }

  if (!token) return false;
  try {
    const secret = await siteKeyBytes(siteId, site.tokenVersion);
    await jwtVerify(token, secret, { audience: siteId });
    return true;
  } catch {
    return false;
  }
}

/**
 * Throws UNAUTHORIZED unless `hasSiteAccess` passes: PUBLIC sites, readers of
 * any role, and (PASSWORD only) holders of a valid visitor cookie.
 */
export async function assertSiteAccess(
  site: { privacyMode: string; tokenVersion: number; userId: string } | null,
  siteId: string,
  ctx: AccessCtx,
) {
  if (!(await hasSiteAccess(site, siteId, ctx))) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Site access required',
    });
  }
}
