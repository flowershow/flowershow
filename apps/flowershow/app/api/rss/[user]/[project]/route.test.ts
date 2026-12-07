// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mocks must be declared before the imports they affect (vi.mock is hoisted)

// Who is reading the site: no one unless a test says otherwise.
vi.mock('@/lib/site-viewer', () => ({ getSiteViewer: vi.fn() }));

vi.mock('@/server/db', () => ({
  default: { site: { findFirst: vi.fn() } },
}));

vi.mock('@/lib/content-store', () => ({
  fetchFile: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/rss', () => ({
  buildRssFeed: vi.fn().mockReturnValue('<rss/>'),
}));

vi.mock('@/lib/site-config', () => ({
  resolveSiteConfig: vi
    .fn()
    .mockReturnValue({ enableRss: true, title: 't', description: 'd' }),
  resolveSiteName: vi.fn(
    (config, projectName) => config?.siteName ?? config?.title ?? projectName,
  ),
}));

vi.mock('@/lib/get-site-url', () => ({
  getSiteUrl: vi.fn().mockReturnValue('http://site.test'),
}));

import {
  refusedOnMembers,
  visitorCookie,
} from '@/__tests__/helpers/site-identities';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';
import { GET } from './route';

const findFirst = prisma.site.findFirst as ReturnType<typeof vi.fn>;

// The site's own host in the test env (NEXT_PUBLIC_SITE_DOMAIN=test.localhost).
const SITE_HOST = 'notes-victim.test.localhost';

function makeReq(host = SITE_HOST, cookie?: string): NextRequest {
  return new NextRequest(`http://${host}/api/rss/victim/notes`, {
    headers: { host, ...(cookie ? { cookie } : {}) },
  });
}

function makeParams() {
  return { params: Promise.resolve({ user: 'victim', project: 'notes' }) };
}

const passwordSite = {
  id: 'site-1',
  privacyMode: 'PASSWORD',
  tokenVersion: 1,
  userId: 'owner-1',
  projectName: 'notes',
  subdomain: 'notes-victim',
  customDomain: null,
  configJson: null,
  blobs: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSiteViewer).mockResolvedValue(null);
});

describe('GET /api/rss — password gate', () => {
  it('returns 404 for a PASSWORD site with no access cookie', async () => {
    findFirst.mockResolvedValue(passwordSite);

    const res = await GET(makeReq(), makeParams());

    expect(res.status).toBe(404);
  });

  it('serves the feed for a public site without a cookie', async () => {
    findFirst.mockResolvedValue({ ...passwordSite, privacyMode: 'PUBLIC' });

    const res = await GET(makeReq(), makeParams());

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<rss/>');
  });
});

describe('GET /api/rss — MEMBERS', () => {
  const viewer = vi.mocked(getSiteViewer);

  it('MEMBERS: 404 for anonymous, lapsed, uninvited and visitor-cookie callers; 200 for a viewer', async () => {
    findFirst.mockResolvedValue({ ...passwordSite, privacyMode: 'MEMBERS' });
    for (const [who, as, cookie] of await refusedOnMembers()) {
      viewer.mockResolvedValue(as);
      const res = await GET(makeReq(SITE_HOST, cookie), makeParams());
      expect([who, res.status]).toEqual([who, 404]);
    }

    viewer.mockResolvedValue({ userId: 'u', role: 'viewer' });
    const res = await GET(makeReq(), makeParams());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<rss/>');
  });

  it('the same visitor cookie admits on a PASSWORD site (the cookie is valid)', async () => {
    findFirst.mockResolvedValue(passwordSite);
    const res = await GET(
      makeReq(SITE_HOST, await visitorCookie()),
      makeParams(),
    );
    expect(res.status).toBe(200);
  });
});

describe('GET /api/rss — bound to the site own host', () => {
  const publicSite = { ...passwordSite, privacyMode: 'PUBLIC' };

  it.each([
    ['dashboard host', 'cloud.test.localhost'],
    ['bare site domain', 'test.localhost'],
    ["another site's subdomain", 'other-someone.test.localhost'],
    ['another custom domain', 'customer.example.org'],
  ])('redirects a request on the %s to the own host', async (_l, host) => {
    findFirst.mockResolvedValue(publicSite);
    const res = await GET(makeReq(host), makeParams());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`http://${SITE_HOST}/rss.xml`);
    expect(await res.text()).not.toContain('<rss');
  });

  it('sets nosniff on the feed', async () => {
    findFirst.mockResolvedValue(publicSite);
    const res = await GET(makeReq(), makeParams());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-robots-tag')).toBeNull();
  });
});

describe('GET /api/rss — anonymous sites', () => {
  const anonSite = {
    ...passwordSite,
    privacyMode: 'PUBLIC',
    isTemporary: true,
    anonymousOwnerId: 'anon-1',
    expiresAt: new Date(Date.now() + 86400000),
  };

  it('serves the feed with noindex', async () => {
    findFirst.mockResolvedValue(anonSite);
    const res = await GET(makeReq(), makeParams());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
  });

  it('returns 404 once the site has expired', async () => {
    findFirst.mockResolvedValue({
      ...anonSite,
      expiresAt: new Date(Date.now() - 1000),
    });
    const res = await GET(makeReq(), makeParams());
    expect(res.status).toBe(404);
  });
});
