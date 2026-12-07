import 'server-only';
import {
  siteAuthzSelect,
  siteRole,
  type SiteAuthzFields,
  type SiteRole,
} from '@/lib/site-authz';
import { isAppHost } from '@/lib/site-host';
import { readOwnerCookie, verifyOwnerToken } from '@/lib/site-owner-session';
import prisma from '@/server/db';

/**
 * Who is reading a site on this request, and their role there right now.
 *
 * Identity comes from exactly one place, chosen by host:
 * - on an app host (cloud, root): the account session;
 * - on a site host (subdomain or custom domain): the site-session cookie,
 *   verified for this site and this host. The account session is ignored
 *   there, so identity stays bound to the host that issued the cookie.
 *
 * The cookie is identity only: `role` is derived per request with `siteRole`
 * over `siteAuthzSelect(userId)`, never read from a token.
 */
export type SiteViewer = { userId: string; role: SiteRole | null };

/** Per-request memo, keyed `${siteId}:${userId}`. Stores the promise so concurrent reads share one query. */
export type SiteViewerCache = Map<string, Promise<SiteViewer | null>>;

/** Who is behind this request on `siteId`: the account session (cloud host) or the site-session cookie verified for this site and `host` (default: the Host header). `role` is derived now, never read from the cookie. */
export async function getSiteViewer(
  siteId: string,
  headers: Headers,
  opts: {
    session?: { user?: { id: string } } | null;
    host?: string | null;
    cache?: SiteViewerCache;
  } = {},
): Promise<SiteViewer | null> {
  const host = opts.host ?? headers.get('host') ?? '';
  const userId = isAppHost(host)
    ? opts.session?.user?.id || null
    : await cookieUserId(siteId, headers, host);
  if (!userId) return null;

  const key = `${siteId}:${userId}`;
  const cached = opts.cache?.get(key);
  if (cached) return cached;
  const pending = loadViewer(siteId, userId);
  opts.cache?.set(key, pending);
  return pending;
}

async function cookieUserId(
  siteId: string,
  headers: Headers,
  host: string,
): Promise<string | null> {
  const token = readOwnerCookie(headers);
  if (!token) return null;
  return verifyOwnerToken(token, { siteId, host });
}

async function loadViewer(siteId: string, userId: string): Promise<SiteViewer> {
  const site: SiteAuthzFields | null = await prisma.site.findUnique({
    where: { id: siteId },
    select: siteAuthzSelect(userId),
  });
  return { userId, role: siteRole(userId, site) };
}
