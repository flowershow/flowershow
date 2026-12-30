// @vitest-environment node
import { CONTENT_TYPE_EXTENSIONS } from '@flowershow/core';
import { SignJWT } from 'jose';
import { NextRequest, NextResponse } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANON_PAGE_CSP } from './lib/anon-site-safety';
import { SITE_ACCESS_COOKIE_NAME } from './lib/const';
import { RENDER_PAGE_HEADER } from './lib/page-like-file';
import type { SiteRole } from './lib/site-authz';
import { siteKeyBytes } from './lib/site-hmac-key';
import { ownerCookieName, STATE_PATTERN } from './lib/site-owner-session';
import middleware, {
  ensureSiteAccess,
  fetchSite,
  fetchSiteByDomain,
  hasNulByte,
  type LookedUpSite,
  legacyDashboardRedirect,
  rewriteRawIfNeeded,
  rewriteSocialCardIfNeeded,
  siteFileRoute,
  siteOwnerRouteIfNeeded,
  withAnonPageCsp,
} from './middleware';

const API_BASE = '/api/raw/victim/notes';

function makeReq(rawUrl: string): NextRequest {
  return new NextRequest(`http://localhost${rawUrl}`);
}

/**
 * The value NextResponse.rewrite() stores in the x-middleware-rewrite header,
 * parsed back into a URL so we can inspect pathname and search independently.
 */
function rewriteTarget(res: ReturnType<typeof rewriteRawIfNeeded>): URL {
  const header = res?.headers.get('x-middleware-rewrite');
  if (!header) throw new Error('expected a rewrite response');
  return new URL(header);
}

describe('NUL byte in the URL', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    '/api/raw/victim/notes/a%00b',
    '/tags/x%00',
    '/api/x?path=a%00b',
    '/api/raw/victim/notes/a\0b',
  ])('finds it in %j', (path) => {
    expect(hasNulByte(makeReq(path).nextUrl)).toBe(true);
  });

  it.each([
    '/api/raw/victim/notes/a.png?v=1',
    '/a%2500b',
    '/my%20note',
    '/2000/100',
  ])('leaves %s alone', (path) => {
    expect(hasNulByte(makeReq(path).nextUrl)).toBe(false);
  });

  it.each([
    'http://localhost/api/raw/victim/notes/a%00b',
    'http://notes-victim.test.localhost/tags/x%00',
  ])('answers 400 without a site lookup for %s', async (address) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const req = new NextRequest(address, {
      headers: { host: new URL(address).host },
    });
    expect((await middleware(req)).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lets an encoded percent sign through to the API route', async () => {
    const res = await middleware(makeReq('/api/raw/victim/notes/a%2500b'));
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });
});

describe('rewriteRawIfNeeded — query strings on raw files (#1345)', () => {
  it('serves a raw .html file that carries a query string, with the query kept out of the blob path', () => {
    const inputPath = '/index.html?cb=123';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    const target = rewriteTarget(res);
    // Blob key is built from the pathname segments — the query must not be folded in.
    expect(target.pathname).toBe('/api/raw/victim/notes/index.html');
    // The query is preserved in the URL so browser caching / tracking params survive.
    expect(target.search).toBe('?cb=123');
  });

  it('handles multiple query params without folding them into the blob path', () => {
    const inputPath = '/index.html?utm_source=x&utm_medium=y';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    const target = rewriteTarget(res);
    expect(target.pathname).toBe('/api/raw/victim/notes/index.html');
    expect(target.search).toBe('?utm_source=x&utm_medium=y');
  });

  it('handles a valueless query param (?a)', () => {
    const inputPath = '/index.html?a';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    const target = rewriteTarget(res);
    expect(target.pathname).toBe('/api/raw/victim/notes/index.html');
    expect(target.search).toBe('?a');
  });

  it('works for non-HTML file types too (.pdf) with a query string', () => {
    const inputPath = '/report.pdf?utm_source=x';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    const target = rewriteTarget(res);
    expect(target.pathname).toBe('/api/raw/victim/notes/report.pdf');
    expect(target.search).toBe('?utm_source=x');
  });

  it('strips the query before building the blob path for a nested file', () => {
    const inputPath = '/docs/guide.html?ref=nav';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    const target = rewriteTarget(res);
    expect(target.pathname).toBe('/api/raw/victim/notes/docs/guide.html');
    expect(target.search).toBe('?ref=nav');
  });

  it('still serves a raw file with no query string (unchanged behavior)', () => {
    const inputPath = '/index.html';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    const target = rewriteTarget(res);
    expect(target.pathname).toBe('/api/raw/victim/notes/index.html');
    expect(target.search).toBe('');
  });

  it('does not treat an extensionless page path as a raw file, even with a query', () => {
    // Markdown / regular pages have no whitelisted extension and must fall
    // through (return null) so the page renderer handles them.
    const inputPath = '/docs/kitchen-sink?utm_source=x';
    const res = rewriteRawIfNeeded(
      inputPath,
      API_BASE,
      makeReq(inputPath),
      null,
    );

    expect(res).toBeNull();
  });
});

describe('rewriteRawIfNeeded — asset types (flowershow-tui)', () => {
  const raw = (p: string) => rewriteRawIfNeeded(p, API_BASE, makeReq(p), null);

  it.each([
    'mod.mjs',
    'lib.cjs',
    'app.wasm',
    'site.webmanifest',
    'font.otf',
    'font.woff2',
    'old.htm',
    'clip.mov',
    'song.m4a',
    'data.tsv',
    'IMAGE.PNG',
  ])('serves %s as a raw file', (file) => {
    expect(rewriteTarget(raw(`/assets/${file}`)).pathname).toBe(
      `/api/raw/victim/notes/assets/${file}`,
    );
  });

  it('serves every extension that has a known content type, except ones that look like page names', () => {
    for (const ext of CONTENT_TYPE_EXTENSIONS) {
      if (ext === 'base' || ext === 'map') continue;
      expect(raw(`/f.${ext}`), ext).not.toBeNull();
    }
  });

  // A note "Knowledge.base.md" gets the slug /Knowledge.base; treating that as
  // a raw file would 404 the page (flowershow-tui review).
  it.each(['/Knowledge.base', '/notes/Road.map'])(
    'leaves page slug %s to the page renderer',
    (p) => {
      expect(raw(p)).toBeNull();
    },
  );

  it('serves archives, documents, ebooks and data downloads', () => {
    for (const ext of ['zip', 'tar', 'gz', 'eot', 'epub', 'docx', 'parquet']) {
      expect(raw(`/f.${ext}`), ext).not.toBeNull();
    }
  });
});

// flowershow-isx: pages link /custom.css?v=<hash>; the raw route needs the
// version to decide whether the response may be cached as immutable.
it('rewriteRawIfNeeded leaves an address to the page when /api/raw asks for it', () => {
  const req = new NextRequest('http://localhost/Node.js', {
    headers: { [RENDER_PAGE_HEADER]: '1' },
  });
  expect(rewriteRawIfNeeded('/Node.js', API_BASE, req, null)).toBeNull();
});

describe('rewriteRawIfNeeded — custom.css stylesheet link', () => {
  it.each([
    ['subdomain', API_BASE],
    ['custom domain', '/api/raw/_domain/docs.example.com'],
  ])(
    'rewrites /custom.css?v= to the raw route with the version kept (%s)',
    (_label, base) => {
      const p = '/custom.css?v=0123456789abcdef';
      const target = rewriteTarget(
        rewriteRawIfNeeded(p, base, makeReq(p), null),
      );
      expect(target.pathname).toBe(`${base}/custom.css`);
      expect(target.search).toBe('?v=0123456789abcdef');
    },
  );
});

describe('rewriteSocialCardIfNeeded (flowershow-1o5)', () => {
  const base = '/api/og/ana/notes';
  const go = (p: string) =>
    rewriteSocialCardIfNeeded(p, base, makeReq(p), null);

  it('rewrites the home card', () => {
    const t = rewriteTarget(go('/_og?v=abc'));
    expect(t.pathname).toBe('/api/og/ana/notes');
    expect(t.searchParams.get('v')).toBe('abc');
  });
  it('rewrites a nested page card', () => {
    expect(rewriteTarget(go('/_og/blog/post?v=abc')).pathname).toBe(
      '/api/og/ana/notes/blog/post',
    );
  });
  it('ignores other paths, including look-alikes', () => {
    expect(go('/blog/_og')).toBeNull();
    expect(go('/_ogre')).toBeNull();
    expect(go('/about')).toBeNull();
  });
});

describe('withAnonPageCsp (flowershow-ctv)', () => {
  it('blocks form submission on anonymous site pages', () => {
    const res = withAnonPageCsp(NextResponse.next(), true);
    expect(res.headers.get('content-security-policy')).toBe(ANON_PAGE_CSP);
  });

  it('leaves claimed site pages unchanged', () => {
    const res = withAnonPageCsp(NextResponse.next(), false);
    expect(res.headers.get('content-security-policy')).toBeNull();
  });
});

describe('siteOwnerRouteIfNeeded — owner sign-in handshake (1pr.15)', () => {
  const site = { id: 'site-1' };
  const HOST = 'notes-alice.test.localhost';
  const go = (path: string) =>
    siteOwnerRouteIfNeeded(
      new NextRequest(`http://${HOST}${path}`),
      site,
      null,
      HOST,
    );

  it('sends sign-in to the cloud authorize endpoint for this host’s site', () => {
    const res = go('/_flowershow/owner/signin?return=%2Fnotes%2Fdraft');
    expect(res?.status).toBe(302);
    expect(res?.headers.get('cache-control')).toBe('no-store');
    const location = new URL(res!.headers.get('location')!);
    expect(`${location.origin}${location.pathname}`).toBe(
      'http://cloud.test.localhost/api/sites/id/site-1/owner/authorize',
    );
    expect(location.searchParams.get('return')).toBe('/notes/draft');
  });

  it('signin sets a one-time state cookie and sends state and its own host to authorize', () => {
    const res = go('/_flowershow/site/signin?return=%2Fdocs');
    const location = res!.headers.get('location')!;
    const state = new URL(location).searchParams.get('state')!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(location).toContain(
      `?return=%2Fdocs&state=${state}&host=notes-alice.test.localhost`,
    );
    const cookie = res!.headers.get('set-cookie')!;
    expect(cookie).toMatch(new RegExp(`^fs_site_state=${state};`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/domain=/i);
    // A fresh state every time.
    const again = new URL(
      go('/_flowershow/site/signin')!.headers.get('location')!,
    ).searchParams.get('state');
    expect(again).not.toBe(state);
  });

  it('marks the state of a restarted sign-in, so a second failure stops', () => {
    const res = go('/_flowershow/site/signin?return=%2Fdocs&retry=1')!;
    const state = new URL(res.headers.get('location')!).searchParams.get(
      'state',
    )!;
    expect(state).toMatch(/^retry-[A-Za-z0-9_-]{22}$/);
    expect(state).toMatch(STATE_PATTERN);
    expect(res.headers.get('set-cookie')).toContain(`fs_site_state=${state};`);
  });

  it('the /_flowershow/site/* aliases route like the owner paths', () => {
    const signin = go('/_flowershow/site/signin?return=%2Fa');
    expect(signin?.status).toBe(302);
    expect(new URL(signin!.headers.get('location')!).pathname).toBe(
      '/api/sites/id/site-1/owner/authorize',
    );
    const callback = rewriteTarget(
      go('/_flowershow/site/callback?code=c&state=s&return=%2F'),
    );
    expect(callback.pathname).toBe('/api/sites/id/site-1/owner/callback');
    expect(callback.searchParams.get('code')).toBe('c');
    expect(callback.searchParams.get('state')).toBe('s');
    expect(rewriteTarget(go('/_flowershow/site/me')).pathname).toBe(
      '/api/sites/id/site-1/owner/me',
    );
    expect(rewriteTarget(go('/_flowershow/site/signout')).pathname).toBe(
      '/api/sites/id/site-1/owner/signout',
    );
    expect(go('/_flowershow/site')).toBeNull();
  });

  it('drops an absolute return URL on sign-in', () => {
    const res = go('/_flowershow/owner/signin?return=https%3A%2F%2Fevil.com');
    expect(
      new URL(res!.headers.get('location')!).searchParams.get('return'),
    ).toBe('/');
  });

  it('rewrites callback, me and signout to the site’s own API routes', () => {
    const callback = rewriteTarget(
      go('/_flowershow/owner/callback?code=c&return=%2F'),
    );
    expect(callback.pathname).toBe('/api/sites/id/site-1/owner/callback');
    expect(callback.searchParams.get('code')).toBe('c');
    expect(rewriteTarget(go('/_flowershow/owner/me')).pathname).toBe(
      '/api/sites/id/site-1/owner/me',
    );
    expect(rewriteTarget(go('/_flowershow/owner/signout')).pathname).toBe(
      '/api/sites/id/site-1/owner/signout',
    );
  });

  it('leaves other paths alone', () => {
    expect(go('/_flowershow/owner')).toBeNull();
    expect(go('/notes')).toBeNull();
  });
});

describe('siteFileRoute — per-site generated files', () => {
  it('routes sitemap.xml, rss.xml and llms.txt for subdomain sites', () => {
    expect(siteFileRoute('/sitemap.xml', 'victim/notes')).toBe(
      '/api/sitemap/victim/notes',
    );
    expect(siteFileRoute('/rss.xml', 'victim/notes')).toBe(
      '/api/rss/victim/notes',
    );
    expect(siteFileRoute('/llms.txt', 'victim/notes')).toBe(
      '/api/llms/victim/notes',
    );
  });

  it('routes llms.txt for custom domains', () => {
    expect(siteFileRoute('/llms.txt', '_domain/example.com')).toBe(
      '/api/llms/_domain/example.com',
    );
  });

  it('leaves other paths, including nested llms.txt files, alone', () => {
    expect(siteFileRoute('/docs/llms.txt', 'victim/notes')).toBeNull();
    expect(siteFileRoute('/llms-full.txt', 'victim/notes')).toBeNull();
    expect(siteFileRoute('/', 'victim/notes')).toBeNull();
  });
});

describe('legacyDashboardRedirect', () => {
  it('sends the old Settings > History URL to the History tab', () => {
    expect(legacyDashboardRedirect('/site/abc/settings/history')).toBe(
      '/site/abc/history',
    );
    expect(legacyDashboardRedirect('/site/abc/settings/history/')).toBe(
      '/site/abc/history',
    );
  });

  it('sends /dashboard/settings/billing to the account billing page', () => {
    expect(legacyDashboardRedirect('/dashboard/settings/billing')).toBe(
      '/settings/billing',
    );
    expect(legacyDashboardRedirect('/dashboard/settings/billing/')).toBe(
      '/settings/billing',
    );
  });

  it('leaves every other path alone', () => {
    expect(legacyDashboardRedirect('/site/abc/settings')).toBeNull();
    // The target itself, or the redirect would loop.
    expect(legacyDashboardRedirect('/settings/billing')).toBeNull();
    expect(legacyDashboardRedirect('/dashboard/settings')).toBeNull();
    expect(legacyDashboardRedirect('/dashboard/settings/billing/x')).toBeNull();
    expect(legacyDashboardRedirect('/site/abc/history')).toBeNull();
    expect(legacyDashboardRedirect('/site/a/b/settings/history')).toBeNull();
    expect(legacyDashboardRedirect('/site/abc/settings/historyx')).toBeNull();
  });
});

describe('fetchSite — forwards the site session to the lookup (PR 2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetchSite forwards only the site-session cookie and the real host', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'site-1', viewerRole: 'viewer' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const req = new NextRequest('http://notes-bob.test.localhost/page', {
      headers: {
        cookie: `other=1; ${ownerCookieName()}=tok.en; site_access_site-1=pw; next-auth.session-token=s`,
      },
    });
    const site = await fetchSite(
      req,
      '/api/sites/_subdomain/notes-bob',
      'notes-bob.test.localhost',
    );
    expect(site?.viewerRole).toBe('viewer');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe(
      'http://test.localhost/api/sites/_subdomain/notes-bob',
    );
    const headers = new Headers(init.headers);
    expect(headers.get('cookie')).toBe(`${ownerCookieName()}=tok.en`);
    expect(headers.get('x-flowershow-site-host')).toBe(
      'notes-bob.test.localhost',
    );
    expect([...headers.keys()].sort()).toEqual([
      'cookie',
      'x-flowershow-site-host',
    ]);
  });

  it('sends no cookie header when the request has no site-session cookie', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{"id":"site-1"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const req = new NextRequest('http://notes-bob.test.localhost/page', {
      headers: { cookie: 'other=1; site_access_site-1=pw' },
    });
    await fetchSite(
      req,
      '/api/sites/_subdomain/notes-bob',
      'Notes-Bob.test.localhost.',
    );
    const headers = new Headers(fetchMock.mock.calls[0]![1].headers);
    expect(headers.has('cookie')).toBe(false);
    expect(headers.get('x-flowershow-site-host')).toBe(
      'notes-bob.test.localhost',
    );
  });
});

describe('fetchSiteByDomain', () => {
  afterEach(() => vi.unstubAllGlobals());
  const saved = (domain: string | null) => {
    const fetch = vi.fn(async (url: URL, _init: { headers: Headers }) =>
      url.pathname === `/api/sites/_domain/${domain}`
        ? Response.json({ id: 's1' })
        : Response.json({ error: 'Not found' }, { status: 404 }),
    );
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('finds a site by its own domain with one lookup', async () => {
    const fetch = saved('example.com');
    expect(await fetchSiteByDomain(makeReq('/'), 'example.com')).toEqual({
      site: { id: 's1' },
      domain: 'example.com',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['example.com', 'www.example.com'],
    ['www.example.com', 'example.com'],
  ])('serves %s from the site saved as %s', async (host, domain) => {
    const fetch = saved(domain);
    expect(await fetchSiteByDomain(makeReq('/'), host)).toEqual({
      site: { id: 's1' },
      domain,
    });
    // A site session is still checked against the host it was made for.
    for (const [, init] of fetch.mock.calls) {
      expect(init.headers.get('x-flowershow-site-host')).toBe(host);
    }
  });

  it('does not try the twin when the lookup itself fails', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ id: 'someone-else' }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchSiteByDomain(makeReq('/'), 'example.com')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('finds nothing when neither name is saved', async () => {
    saved(null);
    expect(await fetchSiteByDomain(makeReq('/'), 'example.com')).toBeNull();
  });
});

describe('ensureSiteAccess — readers pass the gate by role (PR 2)', () => {
  const BASE = {
    id: 'site-1',
    subdomain: 'notes-bob',
    customDomain: null,
    projectName: 'notes',
    tokenVersion: 2,
    user: { username: 'bob' },
  };
  // privacyMode is a plain string so tests can pass MEMBERS and unknown modes.
  const site = (privacyMode: string, viewerRole: SiteRole | null = null) =>
    ({ ...BASE, privacyMode, viewerRole }) as unknown as LookedUpSite;

  async function visitorCookie() {
    const secret = await siteKeyBytes('site-1', 2);
    const token = await new SignJWT({ sid: 'site-1', ver: 2 })
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience('site-1')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);
    return `${SITE_ACCESS_COOKIE_NAME('site-1')}=${token}`;
  }

  function req(cookie?: string) {
    return new NextRequest('http://notes-bob.test.localhost/page?x=1', {
      headers: cookie ? { cookie } : {},
    });
  }

  function expectLoginRedirect(res: NextResponse | null) {
    expect(res?.status).toBe(307);
    expect(res?.headers.get('location')).toBe(
      'http://notes-bob.test.localhost/_login?returnTo=%2Fpage%3Fx%3D1',
    );
  }

  it('passes a public site through', async () => {
    expect(await ensureSiteAccess(req(), site('PUBLIC'), null)).toBeNull();
  });

  it('ensureSiteAccess lets a reader past a PASSWORD or MEMBERS gate without a visitor cookie', async () => {
    for (const mode of ['PASSWORD', 'MEMBERS']) {
      for (const role of [
        'viewer',
        'commenter',
        'editor',
        'admin',
        'owner',
      ] as const) {
        expect(
          await ensureSiteAccess(req(), site(mode, role), null),
        ).toBeNull();
      }
    }
  });

  it('ensureSiteAccess on MEMBERS redirects to /_login?returnTo= for no role, lapsed, and a visitor-cookie holder', async () => {
    expectLoginRedirect(await ensureSiteAccess(req(), site('MEMBERS'), null));
    expectLoginRedirect(
      await ensureSiteAccess(req(), site('MEMBERS', 'lapsed'), null),
    );
    expectLoginRedirect(
      await ensureSiteAccess(req(await visitorCookie()), site('MEMBERS'), null),
    );
  });

  it('ensureSiteAccess on PASSWORD still admits the visitor cookie', async () => {
    expect(
      await ensureSiteAccess(
        req(await visitorCookie()),
        site('PASSWORD'),
        null,
      ),
    ).toBeNull();
    expect(
      await ensureSiteAccess(
        req(await visitorCookie()),
        site('PASSWORD', 'lapsed'),
        null,
      ),
    ).toBeNull();
    expectLoginRedirect(await ensureSiteAccess(req(), site('PASSWORD'), null));
    expectLoginRedirect(
      await ensureSiteAccess(req(), site('PASSWORD', 'lapsed'), null),
    );
    expectLoginRedirect(
      await ensureSiteAccess(
        req(`${SITE_ACCESS_COOKIE_NAME('site-1')}=forged`),
        site('PASSWORD'),
        null,
      ),
    );
  });

  it('an unknown privacy mode fails closed even with a visitor cookie', async () => {
    expectLoginRedirect(
      await ensureSiteAccess(req(await visitorCookie()), site('SECRET'), null),
    );
  });
});
