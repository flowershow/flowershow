import { CONTENT_TYPE_EXTENSIONS } from '@flowershow/core';
import { jwtVerify } from 'jose';
import { type NextRequest, NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import type { PostHog } from 'posthog-node';
import { env } from '@/env.mjs';
import { ANON_PAGE_CSP } from './lib/anon-site-safety';
import { signedInLoginTarget } from './lib/auth-redirect';
import { SITE_ACCESS_COOKIE_NAME } from './lib/const';
import type { InternalSite } from './lib/db/internal';
import { getDomainVariant } from './lib/domains';
import { getSiteUrl } from './lib/get-site-url';
import { oauthEnabled } from './lib/oauth/config';
import { RENDER_PAGE_HEADER } from './lib/page-like-file';
import { isRestricted } from './lib/privacy-mode';
import { resolveSiteAlias } from './lib/resolve-site-alias';
import PostHogClient from './lib/server-posthog';
import { roleAllows, type SiteRole } from './lib/site-authz';
import { siteKeyBytes } from './lib/site-hmac-key';
import { normalizeHost } from './lib/site-host';
import {
  OWNER_PATHS,
  ownerCookieName,
  RETRY_STATE_PREFIX,
  SITE_PATHS,
  safeReturnPath,
  stateCookieAttributes,
  stateCookieName,
} from './lib/site-owner-session';

export const config = {
  matcher: [
    // Match API routes for CORS
    '/api/:path*',
    // Match everything except:
    // - /api (handled above)
    // - Next internals
    // - /_static (public)
    // - /_vercel
    '/((?!api/|_next/|_static/|_vercel).*)',
  ],
};

export default async function middleware(req: NextRequest) {
  const url = req.nextUrl;

  if (hasNulByte(url)) {
    return new NextResponse('400 Bad Request', { status: 400 });
  }

  // Handle CORS for API routes (Obsidian plugin)
  if (url.pathname.startsWith('/api/')) {
    const origin = req.headers.get('origin');
    const isAllowedOrigin = origin === 'app://obsidian.md';

    // Handle preflight OPTIONS request
    if (req.method === 'OPTIONS') {
      return new NextResponse(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': isAllowedOrigin ? origin : '',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
          'Access-Control-Allow-Headers':
            'Content-Type, Authorization, X-Flowershow-CLI-Version, X-Flowershow-Plugin-Version, X-Flowershow-Allow-GitHub-Sync-Overwrite',
        },
      });
    }

    // For other API requests, add CORS headers and continue
    const response = NextResponse.next();
    if (isAllowedOrigin) {
      response.headers.set('Access-Control-Allow-Origin', origin);
    }
    return response;
  }

  const posthog = PostHogClient();

  // 0) PostHog proxy
  if (url.pathname === '/relay-qYYb/geo') {
    return visitorGeo(req);
  }
  if (url.pathname.startsWith('/relay-qYYb/')) {
    return proxyPostHog(req);
  }

  const isSecure =
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
  const protocol = isSecure ? 'https' : 'http';

  // 1) Normalize hostname (handle Vercel preview)
  let hostname = req.headers.get('host')!;
  if (hostname.endsWith(`.${env.NEXT_PUBLIC_VERCEL_DEPLOYMENT_SUFFIX}`)) {
    hostname = env.NEXT_PUBLIC_ROOT_DOMAIN;
  }

  // 2) Normalize path + query (translate + → %20 for UX)
  const normalizedPath = normalizePath(url);
  const { pathname, search } = normalizedPath;
  const path = pathname + search;
  const searchParams = search; // Preserve for rewrites

  // Build PostHog bootstrap cookie once for all routes
  const phBootstrap = await buildPHBootstrapCookie(req, posthog, hostname);

  // 3) Legacy user-site paths: flowershow.app/@user/project/... are gone.
  // These pre-subdomain URLs (content now lives at *.flowershow.me) were the
  // largest impression source on the marketing domain and dragged its
  // site-wide search quality. We previously 301-forwarded them, but a 301 to
  // live 200 content kept them indexed indefinitely, so we now return 410 Gone
  // to have search engines deindex them. See SEO audit 2026-08.
  if (hostname === 'flowershow.app' && pathname.startsWith('/@')) {
    return withPHBootstrapCookie(
      new NextResponse('410 Gone', {
        status: 410,
        headers: { 'X-Robots-Tag': 'noindex' },
      }),
      phBootstrap,
    );
  }

  // 4) Cloud app (authentication required)
  if (hostname === env.NEXT_PUBLIC_CLOUD_DOMAIN) {
    const session = await getToken({ req });

    if (!session && pathname !== '/login') {
      // Preserve the original URL as callbackUrl for post-login redirect
      const callbackUrl = encodeURIComponent(path);
      return withPHBootstrapCookie(
        NextResponse.redirect(
          new URL(`/login?callbackUrl=${callbackUrl}`, req.url),
        ),
        phBootstrap,
      );
    }
    const legacy = legacyDashboardRedirect(pathname);
    if (legacy) {
      return withPHBootstrapCookie(
        NextResponse.redirect(new URL(legacy, req.url)),
        phBootstrap,
      );
    }
    if (pathname === '/login') {
      if (session) {
        return withPHBootstrapCookie(
          NextResponse.redirect(
            signedInLoginTarget({
              params: req.nextUrl.searchParams,
              baseUrl: new URL(req.url).origin,
              allowedHosts: [
                env.NEXT_PUBLIC_HOME_DOMAIN,
                env.NEXT_PUBLIC_CLOUD_DOMAIN,
                env.NEXT_PUBLIC_ROOT_DOMAIN,
              ],
            }),
          ),
          phBootstrap,
        );
      }
      return withPHBootstrapCookie(
        // With the query: the page names the site in `callbackUrl`.
        NextResponse.rewrite(new URL(`/login${req.nextUrl.search}`, req.url)),
        phBootstrap,
      );
    }

    if (pathname.startsWith('/cli/')) {
      return withPHBootstrapCookie(
        NextResponse.rewrite(new URL(path, req.url)),
        phBootstrap,
      );
    }

    // MCP OAuth consent (flowershow-3fr.2): never framed (clickjacking on Allow).
    // Referrer-Policy same-origin, not no-referrer: the request id still never
    // leaves in a Referer, but under no-referrer a native form POST (Allow
    // clicked before hydration) carries Origin: null, which the server
    // action rejects with a 400.
    if (pathname === '/oauth/consent') {
      const res = NextResponse.rewrite(new URL(path, req.url));
      res.headers.set('X-Frame-Options', 'DENY');
      res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
      res.headers.set('Referrer-Policy', 'same-origin');
      res.headers.set('Cache-Control', 'no-store');
      return withPHBootstrapCookie(res, phBootstrap);
    }

    return withPHBootstrapCookie(
      NextResponse.rewrite(new URL(`/dashboard${path}`, req.url)),
      phBootstrap,
    );
  }

  // 5) Root domain (my.flowershow.app) — redirect to new subdomain URL
  if (hostname === env.NEXT_PUBLIC_ROOT_DOMAIN) {
    if (pathname === '/sitemap.xml')
      return rewrite(`/sitemap.xml`, req, phBootstrap);
    if (pathname === '/robots.txt')
      return rewrite(`/robots.txt`, req, phBootstrap);

    const aliasResolved = resolveSiteAlias(pathname, 'from');
    const match = aliasResolved.match(/^\/@([^/]+)\/([^/]+)(.*)/);

    if (!match) return rewrite(`/not-found`, req, phBootstrap);

    const [, username, projectname, slug = ''] = match;

    const site = await fetchSite(
      req,
      `/api/sites/${username}/${projectname}`,
      hostname,
    );
    if (!site) return rewrite(`/not-found`, req, phBootstrap);

    const subdomain = site.subdomain;

    return withPHBootstrapCookie(
      NextResponse.redirect(
        new URL(
          `${protocol}://${subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}${slug}${searchParams}`,
          req.url,
        ),
        { status: 301 },
      ),
      phBootstrap,
    );
  }

  // 6) Flowershow home domain
  if (hostname === env.NEXT_PUBLIC_HOME_DOMAIN) {
    if (pathname === '/dragndrop') {
      return rewrite(`/dragndrop`, req, phBootstrap);
    }

    if (pathname === '/claim') {
      return rewrite(`/dragndrop${path}`, req, phBootstrap);
    }

    if (pathname === '/report-abuse') {
      return rewrite(`/dragndrop${path}`, req, phBootstrap);
    }

    if (pathname === '/.well-known/openai-apps-challenge') {
      return rewrite('/api/openai-apps-challenge', req, phBootstrap);
    }

    const oauthPath = oauthRewritePath(pathname);
    if (oauthPath) return rewrite(`${oauthPath}${search}`, req, phBootstrap);
  }

  // 7a) Root site domain (e.g. flowershow.me) — redirect to home
  if (hostname === env.NEXT_PUBLIC_SITE_DOMAIN) {
    return withPHBootstrapCookie(
      NextResponse.redirect(
        new URL(`${protocol}://${env.NEXT_PUBLIC_HOME_DOMAIN}`, req.url),
        { status: 302 },
      ),
      phBootstrap,
    );
  }

  // 7) Subdomain sites: {projectName}-{username}.flowershow.me
  if (hostname.endsWith(`.${env.NEXT_PUBLIC_SITE_DOMAIN}`)) {
    const subdomain = hostname.slice(
      0,
      -(env.NEXT_PUBLIC_SITE_DOMAIN.length + 1),
    );

    const site = await fetchSite(
      req,
      `/api/sites/_subdomain/${subdomain}`,
      hostname,
    );
    if (!site) return rewrite(`/not-found`, req, phBootstrap);

    const { username } = site.user;
    const projectname = site.projectName;

    if (pathname === '/robots.txt') {
      return rewrite(`/api/robots/${hostname}`, req, phBootstrap);
    }

    const ownerRoute = siteOwnerRouteIfNeeded(req, site, phBootstrap, hostname);
    if (ownerRoute) return ownerRoute;

    if (pathname === '/_login') {
      const res = rewrite(
        `/site-access/${username}/${projectname}`,
        req,
        phBootstrap,
      );
      res.headers.set('X-Robots-Tag', 'noindex');
      return res;
    }

    // Social card images bypass the gate (crawlers have no cookies).
    const socialCard = rewriteSocialCardIfNeeded(
      path,
      `/api/og/${username}/${projectname}`,
      req,
      phBootstrap,
    );
    if (socialCard) return socialCard;

    const guard = await ensureSiteAccess(req, site, phBootstrap);
    if (guard) return guard;

    // Per-site sitemap.xml, rss.xml and llms.txt
    const searchPath = searchRoute(pathname, `${username}/${projectname}`);
    if (searchPath) return rewrite(searchPath, req, phBootstrap);

    const siteFile = siteFileRoute(pathname, `${username}/${projectname}`);
    if (siteFile) return rewrite(siteFile, req, phBootstrap);

    // Raw files (images, .md, .pdf, .html) are served after the password
    // gate, so restricted sites redirect to login here.
    const raw = rewriteRawIfNeeded(
      path,
      `/api/raw/${username}/${projectname}`,
      req,
      phBootstrap,
    );
    if (raw) return raw;

    return withAnonPageCsp(
      rewrite(
        `/site/${username}/${projectname}${pathname}${searchParams}`,
        req,
        phBootstrap,
      ),
      site.anonymous === true,
    );
  }

  // 8) Custom domains
  if (pathname === '/robots.txt') {
    return rewrite(`/api/robots/${hostname}`, req, phBootstrap);
  }

  // Look up site
  const found = await fetchSiteByDomain(req, hostname);
  if (!found) return rewrite(`/not-found`, req, phBootstrap);
  const { site, domain } = found;

  const ownerRoute = siteOwnerRouteIfNeeded(req, site, phBootstrap, hostname);
  if (ownerRoute) return ownerRoute;

  // Per-site login page
  if (pathname === '/_login') {
    const res = rewrite(`/site-access/_domain/${domain}`, req, phBootstrap);
    res.headers.set('X-Robots-Tag', 'noindex');
    return res;
  }

  // Social card images also bypass the gate (crawlers have no cookies).
  const socialCard = rewriteSocialCardIfNeeded(
    path,
    `/api/og/_domain/${domain}`,
    req,
    phBootstrap,
  );
  if (socialCard) return socialCard;

  // Password gate
  const guard = await ensureSiteAccess(req, site, phBootstrap);
  if (guard) return guard;

  // Per-site sitemap.xml, rss.xml and llms.txt. For custom domains:
  // username "_domain", project = domain
  const searchPath = searchRoute(pathname, `_domain/${domain}`);
  if (searchPath) return rewrite(searchPath, req, phBootstrap);

  const siteFile = siteFileRoute(pathname, `_domain/${domain}`);
  if (siteFile) return rewrite(siteFile, req, phBootstrap);

  // Raw files (images included) served after the password gate.
  const raw = rewriteRawIfNeeded(
    path,
    `/api/raw/_domain/${domain}`,
    req,
    phBootstrap,
  );
  if (raw) return raw;

  // Render custom-domain site (path already includes search params)
  return withPHBootstrapCookie(
    NextResponse.rewrite(new URL(`/site/_domain/${domain}${path}`, req.url)),
    phBootstrap,
  );
}

/* ───────────────────────────── Helpers ───────────────────────────── */

const OAUTH_ENDPOINTS = new Set([
  '/oauth/authorize',
  '/oauth/token',
  '/oauth/register',
  '/oauth/revoke',
]);

/**
 * Postgres refuses a NUL byte in text, so a query with one fails with a 500.
 * The URL parser keeps `%00` encoded and encodes a raw NUL the same way.
 * `%2500` does not match: it is a percent sign and `00`, valid in a file name.
 */
export function hasNulByte(url: Pick<URL, 'pathname' | 'search'>): boolean {
  return url.pathname.includes('%00') || url.search.includes('%00');
}

/**
 * Old dashboard URLs on the cloud domain that now live elsewhere. Handled here
 * rather than as a page under `settings/`, because that layout needs admin and
 * would 404 an editor before the redirect ran.
 */
export function legacyDashboardRedirect(pathname: string): string | null {
  // Linked from an email we sent. `/dashboard` is where the pages live inside
  // the app, not part of the address on the cloud domain.
  if (/^\/dashboard\/settings\/billing\/?$/.test(pathname)) {
    return '/settings/billing';
  }
  const m = pathname.match(/^\/site\/([^/]+)\/settings\/history\/?$/);
  return m ? `/site/${m[1]}/history` : null;
}

/**
 * MCP OAuth authorization server on the home domain (flowershow-3fr): map
 * /.well-known/* discovery and /oauth/* endpoints to their route handlers.
 * Returns null (fall through to the content site) when switched off.
 */
export function oauthRewritePath(pathname: string): string | null {
  if (!oauthEnabled()) return null;
  if (OAUTH_ENDPOINTS.has(pathname)) return `/api${pathname}`;
  if (
    pathname === '/.well-known/oauth-authorization-server' ||
    pathname === '/.well-known/openid-configuration'
  ) {
    return `/api/oauth/well-known${pathname.slice('/.well-known'.length)}`;
  }
  if (
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname === '/.well-known/oauth-protected-resource/api/mcp'
  ) {
    return `/api/oauth/well-known${pathname.slice('/.well-known'.length)}`;
  }
  return null;
}

/**
 * Per-site generated files, served after the password gate: the API route for
 * `pathname`, or null. `sitePath` is `<username>/<project>` or
 * `_domain/<hostname>`. /llms.txt goes to its route even when the site
 * publishes its own llms.txt: the route serves that file first.
 */
export function siteFileRoute(
  pathname: string,
  sitePath: string,
): string | null {
  switch (pathname) {
    case '/sitemap.xml':
      return `/api/sitemap/${sitePath}`;
    case '/rss.xml':
      return `/api/rss/${sitePath}`;
    case '/llms.txt':
      return `/api/llms/${sitePath}`;
    default:
      return null;
  }
}

/**
 * `/_search/<rest>` on a site host is the search proxy. Runs after the password
 * gate; the route re-checks access itself. `sitePath` as for siteFileRoute.
 */
export function searchRoute(pathname: string, sitePath: string): string | null {
  if (pathname !== '/_search/multi_search') return null;
  return `/api/search/${sitePath}/multi_search`;
}

/**
 * Anonymous (unclaimed) sites' rendered pages may not submit forms: raw HTML
 * in their Markdown is not sanitised (flowershow-ctv). Claimed sites: unchanged.
 */
export function withAnonPageCsp(res: NextResponse, anonymous: boolean) {
  if (anonymous) {
    res.headers.set('Content-Security-Policy', ANON_PAGE_CSP);
  }
  return res;
}

function rewrite(targetPath: string, req: NextRequest, ph?: PHBootstrap) {
  return withPHBootstrapCookie(
    NextResponse.rewrite(new URL(targetPath, req.url)),
    ph ?? null,
  );
}

/** 16 random bytes, base64url: the one-time sign-in state (matches STATE_PATTERN). */
function newSignInState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Sign-in handshake on a site host, for every role (flowershow-1pr.15, PR 2).
 * `/_flowershow/site/*` and the original `/_flowershow/owner/*` paths route
 * identically. Served before the password gate so anyone can sign in on a
 * restricted site. The site id comes from this host's lookup, never from the
 * request, so a code or cookie can only act for the site this host serves.
 * `hostname` is this request's host as the middleware computed it; authorize
 * sends the callback back here when it is one of the site's hosts, so the state
 * cookie set here is the one the callback checks.
 */
export function siteOwnerRouteIfNeeded(
  req: NextRequest,
  site: { id: string },
  ph: PHBootstrap,
  hostname: string,
) {
  const { pathname, search, searchParams } = req.nextUrl;
  const api = `/api/sites/id/${encodeURIComponent(site.id)}/owner`;
  const route = [OWNER_PATHS, SITE_PATHS]
    .flatMap((paths) => Object.entries(paths))
    .find(([, path]) => path === pathname)?.[0];
  switch (route) {
    case 'signin': {
      const returnPath = safeReturnPath(searchParams.get('return'));
      const secure =
        env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
        env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
      const cloud = `${secure ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;
      const state =
        (searchParams.get('retry') === '1' ? RETRY_STATE_PREFIX : '') +
        newSignInState();
      const res = NextResponse.redirect(
        `${cloud}${api}/authorize?return=${encodeURIComponent(returnPath)}` +
          `&state=${state}&host=${encodeURIComponent(normalizeHost(hostname))}`,
        302,
      );
      res.cookies.set({
        name: stateCookieName(),
        value: state,
        ...stateCookieAttributes(),
      });
      res.headers.set('Cache-Control', 'no-store');
      return res;
    }
    case 'callback':
      return rewrite(`${api}/callback${search}`, req, ph);
    case 'me':
      return rewrite(`${api}/me`, req, ph);
    case 'signout':
      return rewrite(`${api}/signout`, req, ph);
    default:
      return null;
  }
}

function normalizePath(url: URL) {
  const pathname = url.pathname.replace(/\+/g, '%20');
  const search = url.search; // already encoded
  return { pathname, search };
}

/** The public site lookup, plus the role of the reader behind this request. */
export type LookedUpSite = InternalSite & {
  anonymous?: boolean;
  viewerRole?: SiteRole | null;
};

/**
 * Resolve a site through the lookup route. Forwards exactly two headers: the
 * site-session cookie (when the request carries one; never any other cookie)
 * and `x-flowershow-site-host`, the normalized host this middleware serves.
 * The route verifies the cookie for that site and host and returns
 * `viewerRole`, so the gate can admit invited readers.
 */
export async function fetchSite(
  req: NextRequest,
  apiPath: string,
  hostname: string,
): Promise<LookedUpSite | null> {
  const site = await lookUpSite(req, apiPath, hostname);
  return site === 'not_found' ? null : site;
}

/** As fetchSite, but tells a site that doesn't exist from a failed lookup (null). */
async function lookUpSite(
  req: NextRequest,
  apiPath: string,
  hostname: string,
): Promise<LookedUpSite | 'not_found' | null> {
  try {
    const apiOrigin = `${req.nextUrl.protocol}//${env.NEXT_PUBLIC_ROOT_DOMAIN}`;
    const headers = new Headers();
    const sessionCookie = req.cookies.get(ownerCookieName())?.value;
    if (sessionCookie) {
      headers.set('cookie', `${ownerCookieName()}=${sessionCookie}`);
    }
    headers.set('x-flowershow-site-host', normalizeHost(hostname));
    const res = await fetch(new URL(apiPath, apiOrigin), {
      cache: 'no-store',
      headers,
    });
    if (res.status === 404) return 'not_found';
    if (!res.ok) throw new Error('Site fetch failed');
    const site = await res.json();
    return (site as LookedUpSite) ?? null;
  } catch {
    return null;
  }
}

/**
 * The site served on a custom domain, and the domain it is saved under. Right
 * after a site switches between www and bare, requests still arrive on the old
 * name until Vercel's redirect for it is live. They get the site too, instead
 * of a 404. Not a redirect: Vercel may still send the new name to the old one.
 */
export async function fetchSiteByDomain(
  req: NextRequest,
  hostname: string,
): Promise<{ site: LookedUpSite; domain: string } | null> {
  for (const domain of [hostname, getDomainVariant(hostname)]) {
    const site = await lookUpSite(
      req,
      `/api/sites/_domain/${domain}`,
      hostname,
    );
    // After a failure the twin could be someone else's site.
    if (site === null) return null;
    if (site !== 'not_found') return { site, domain };
  }
  return null;
}

/**
 * The edge gate for a restricted site. A reader (viewer and up, from the
 * forwarded site session) passes on any restricted mode; on a PASSWORD site
 * the visitor cookie also passes. Everyone else goes to the login page.
 */
export async function ensureSiteAccess(
  req: NextRequest,
  site: InternalSite & { viewerRole?: SiteRole | null },
  ph: PHBootstrap,
) {
  if (!isRestricted(site.privacyMode)) return null;
  if (roleAllows(site.viewerRole, 'read')) return null;

  if (site.privacyMode === 'PASSWORD') {
    const cookie = req.cookies.get(SITE_ACCESS_COOKIE_NAME(site.id));
    if (cookie) {
      try {
        const secret = await siteKeyBytes(site.id, site.tokenVersion);
        await jwtVerify(cookie.value, secret, { audience: site.id });
        return null; // verified
      } catch {
        // invalid or stale: fall through to the login page
      }
    }
  }

  return redirectToSiteLogin(req, site, ph);
}

function redirectToSiteLogin(
  req: NextRequest,
  site: InternalSite,
  ph: PHBootstrap,
) {
  const returnTo = encodeURIComponent(
    req.nextUrl.pathname + req.nextUrl.search,
  );
  const loginUrl = `${getSiteUrl(site)}/_login?returnTo=${returnTo}`;
  return withPHBootstrapCookie(
    NextResponse.redirect(new URL(loginUrl, req.url), 307),
    ph,
  );
}

/**
 * Whitelist of known file extensions for raw file serving.
 * Only files with these extensions will be treated as raw assets.
 *
 * NOTE: Multi-part extensions (e.g., .tar.gz, .d.ts) are not currently supported.
 * Only the last segment after the final dot is checked against this whitelist.
 */
// Every type in the shared content-type map (so assets HTML sites load, like
// .mjs or .wasm, are served).
// Excluded: extensions that are plausible endings of note titles, whose page
// slugs (e.g. "Knowledge.base.md" -> /Knowledge.base) would otherwise be
// taken for raw files and 404. Source maps and Obsidian .base files aren't
// needed at their own URL.
const PAGE_LIKE_EXTENSIONS = new Set(['base', 'map']);
const KNOWN_FILE_EXTENSIONS = new Set(
  [...CONTENT_TYPE_EXTENSIONS].filter((ext) => !PAGE_LIKE_EXTENSIONS.has(ext)),
);

/**
 * Social card images (/_og, /_og/<slug>) for link previews. Served before the
 * password gate because crawlers have no cookies; the handler itself never
 * reveals page content for protected sites (flowershow-1o5).
 */
export function rewriteSocialCardIfNeeded(
  inputPath: string,
  apiBase: string,
  req: NextRequest,
  ph: PHBootstrap,
) {
  const q = inputPath.indexOf('?');
  const pathPart = q === -1 ? inputPath : inputPath.slice(0, q);
  const search = q === -1 ? '' : inputPath.slice(q);
  if (pathPart !== '/_og' && !pathPart.startsWith('/_og/')) return null;
  return rewrite(
    `${apiBase}${pathPart.slice('/_og'.length)}${search}`,
    req,
    ph,
  );
}

/**
 * Determines if a path should be rewritten as a raw file request.
 * Uses a whitelist approach to identify valid file extensions, which handles
 * edge cases where filenames contain dots (e.g., "my.config.json", "file.v2.png").
 *
 * Only checks the extension in the filename (last path segment), not in folder names.
 *
 * @param inputPath - The request path (may include query parameters)
 * @param apiBase - The API base path to rewrite to
 * @param req - The Next.js request object
 * @param ph - The PostHog bootstrap cookie data
 * @returns NextResponse for rewrite, or null if not a raw file
 */
export function rewriteRawIfNeeded(
  inputPath: string,
  apiBase: string,
  req: NextRequest,
  ph: PHBootstrap,
  allowedExtensions: Set<string> = KNOWN_FILE_EXTENSIONS,
) {
  // /api/raw found no such file, but a page with this address
  if (req.headers.has(RENDER_PAGE_HEADER)) return null;

  // Split the pathname from the query string. The query must not influence
  // extension detection or the blob key — it only rides along on the final URL
  // so browser caching / tracking params (?utm_source=, ?cb=) survive (#1345).
  const queryIndex = inputPath.indexOf('?');
  const pathPart =
    queryIndex === -1 ? inputPath : inputPath.slice(0, queryIndex);
  const search = queryIndex === -1 ? '' : inputPath.slice(queryIndex);
  if (!pathPart) return null;

  // Get the filename (last segment of the path)
  const lastSlashIndex = pathPart.lastIndexOf('/');
  const filename =
    lastSlashIndex === -1 ? pathPart : pathPart.slice(lastSlashIndex + 1);

  // Find the last dot in the filename to identify potential extension
  const lastDotIndex = filename.lastIndexOf('.');
  if (lastDotIndex === -1) return null; // No extension found

  // Extract the potential extension (everything after the last dot, without the dot itself)
  const potentialExt = filename.slice(lastDotIndex + 1).toLowerCase();

  // Check if the extension is in our whitelist of known file types
  // This prevents false positives where dots are part of the filename
  // (e.g., "my.data.file" won't be treated as having a "file" extension)
  if (!allowedExtensions.has(potentialExt)) {
    return null; // Not a recognized file extension, treat as regular path
  }

  // Normalize and encode each path segment. Only the pathname is encoded into
  // the blob key; the query string is re-appended verbatim afterwards.
  const encoded = pathPart.split('/').map(normaliseSegment).join('/');

  return withPHBootstrapCookie(
    NextResponse.rewrite(new URL(`${apiBase}${encoded}${search}`, req.url)),
    ph,
  );
}

/**
 * Normalise a single path segment:
 * 1. Escape stray % so decodeURIComponent won't throw
 * 2. Decode valid encodings
 * 3. Re-encode cleanly
 */
function normaliseSegment(raw: string) {
  const fixed = raw.replace(/%(?![0-9A-Fa-f]{2})/g, '%25');
  let decoded: string;
  try {
    decoded = decodeURIComponent(fixed);
  } catch {
    decoded = fixed;
  }
  return encodeURIComponent(decoded);
}

function proxyPostHog(req: NextRequest) {
  const url = req.nextUrl;
  const isStatic = url.pathname.startsWith('/relay-qYYb/static/');
  const hostname = isStatic ? 'eu-assets.i.posthog.com' : 'eu.i.posthog.com';

  const proxied = url.clone();
  proxied.protocol = 'https:';
  proxied.hostname = hostname;
  proxied.port = '443';
  proxied.pathname = url.pathname.replace(/^\/relay-qYYb/, ''); // strip prefix

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('host', hostname);
  requestHeaders.delete('cookie');

  return NextResponse.rewrite(proxied, {
    request: { headers: requestHeaders },
  });
}

// PostHog drops the IP of cookieless events before its GeoIP step
// (posthog/posthog#48660), so the client attaches the location Vercel already
// derived from the IP (see providers/posthog-provider.tsx). The IP itself
// never leaves here.
function visitorGeo(req: NextRequest) {
  const city = req.headers.get('x-vercel-ip-city');
  return NextResponse.json(
    {
      country: req.headers.get('x-vercel-ip-country'),
      region: req.headers.get('x-vercel-ip-country-region'),
      city: city ? decodeURIComponent(city) : null,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  );
}

type PHBootstrap = {
  name: string;
  value: {
    distinctID: string;
    featureFlags: Record<string, string | boolean>;
    featureFlagsPayloads: Record<string, any>;
  };
} | null;

async function buildPHBootstrapCookie(
  req: NextRequest,
  posthog: PostHog,
  hostname: string,
) {
  // Only for real HTML page views
  const isGet = req.method === 'GET';
  const accept = req.headers.get('accept') || '';
  const isHtml = accept.includes('text/html');
  if (!isGet || !isHtml) return null;

  // Published sites are cookieless, and flowershow.app and the dashboard set
  // PostHog cookies only after the visitor accepts them (see
  // providers/posthog-provider.tsx), so bootstrap only with that consent.
  if (
    hostname !== env.NEXT_PUBLIC_HOME_DOMAIN &&
    hostname !== env.NEXT_PUBLIC_CLOUD_DOMAIN
  ) {
    return null;
  }

  const apiKey = env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!apiKey) return null;
  if (req.cookies.get(`__ph_opt_in_out_${apiKey}`)?.value !== '1') return null;

  // Try to reuse PH’s own cookie if it exists (so the user keeps the same distinct_id)
  const phCookieName = `ph_${apiKey}_posthog`;
  const phCookie = req.cookies.get(phCookieName);

  let distinctId: string;
  try {
    distinctId = phCookie
      ? JSON.parse(phCookie.value)?.distinct_id
      : crypto.randomUUID();
  } catch {
    distinctId = crypto.randomUUID();
  }

  try {
    const data = await posthog.getAllFlagsAndPayloads(distinctId);
    const bootstrapData = {
      distinctID: distinctId,
      featureFlags: data.featureFlags ?? {},
      featureFlagsPayloads: data.featureFlagPayloads ?? {},
    };

    return {
      name: 'ph_bootstrap',
      value: bootstrapData,
    };
  } catch {
    return null;
  }
}

function withPHBootstrapCookie(res: NextResponse, ph: PHBootstrap) {
  if (!ph) return res;
  const cookieName = ph.name;
  const cookieValue = JSON.stringify(ph.value);
  res.cookies.set(cookieName, cookieValue, {
    httpOnly: false,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 10,
  });
  res.headers.set(
    'Vary',
    [res.headers.get('Vary'), 'Cookie'].filter(Boolean).join(', '),
  );
  return res;
}
