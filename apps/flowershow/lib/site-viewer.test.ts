// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const findUnique = vi.fn();
vi.mock('@/server/db', () => ({
  default: {
    site: { findUnique: (...args: unknown[]) => findUnique(...args) },
  },
}));

import { ownerCookieName, signOwnerToken } from './site-owner-session';
import { getSiteViewer, type SiteViewerCache } from './site-viewer';

// Test env (vitest.setup.ts): the cloud host is cloud.test.localhost; sites
// live on <subdomain>.test.localhost. SITE_ACCESS_JWT_SECRET is set there too.
const CLOUD = 'cloud.test.localhost';
const SITE_HOST = 'notes-alice.test.localhost';
const SITE_ID = 'site-1';

function headersFor(host: string, token?: string) {
  const h = new Headers({ host });
  if (token) h.set('cookie', `other=1; ${ownerCookieName()}=${token}`);
  return h;
}

const cookieFor = (userId: string, host = SITE_HOST, siteId = SITE_ID) =>
  signOwnerToken({ siteId, userId, host });

const row = (
  members: Array<{ userId: string; role: string }> = [],
  plan = 'PREMIUM',
) => ({ userId: 'owner-1', plan, planSource: null, members });

const session = (id: string) => ({ session: { user: { id } } });

beforeEach(() => {
  findUnique.mockReset();
  findUnique.mockResolvedValue(row());
});

describe('getSiteViewer', () => {
  it('on an app host prefers the account session over the cookie', async () => {
    findUnique.mockResolvedValue(row([{ userId: 'u1', role: 'VIEWER' }]));
    const token = await cookieFor('u2', CLOUD);
    const viewer = await getSiteViewer(
      SITE_ID,
      headersFor(CLOUD, token),
      session('u1'),
    );
    expect(viewer).toEqual({ userId: 'u1', role: 'viewer' });
  });

  it('on a site host the account session is ignored; only the site cookie counts', async () => {
    const viewer = await getSiteViewer(
      SITE_ID,
      headersFor(SITE_HOST),
      session('u1'),
    );
    expect(viewer).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('verifies the site cookie for this site and host, then loads the role', async () => {
    findUnique.mockResolvedValue(row([{ userId: 'u2', role: 'VIEWER' }]));
    const token = await cookieFor('u2');
    const viewer = await getSiteViewer(SITE_ID, headersFor(SITE_HOST, token));
    expect(viewer).toEqual({ userId: 'u2', role: 'viewer' });
    expect(findUnique).toHaveBeenCalledTimes(1);
    const arg = findUnique.mock.calls[0]![0];
    expect(arg.where).toEqual({ id: SITE_ID });
    expect(arg.select.members.where).toEqual({ userId: 'u2' });
  });

  it('opts.host takes precedence over the Host header', async () => {
    findUnique.mockResolvedValue(row([{ userId: 'u2', role: 'VIEWER' }]));
    const token = await cookieFor('u2');
    const h = headersFor('evil-bob.test.localhost', token);
    expect(await getSiteViewer(SITE_ID, h)).toBeNull();
    expect(await getSiteViewer(SITE_ID, h, { host: SITE_HOST })).toEqual({
      userId: 'u2',
      role: 'viewer',
    });
  });

  it('returns null without a cookie, for another site or host, and never queries then', async () => {
    expect(await getSiteViewer(SITE_ID, headersFor(SITE_HOST))).toBeNull();
    const otherSite = await cookieFor('u2', SITE_HOST, 'site-2');
    expect(
      await getSiteViewer(SITE_ID, headersFor(SITE_HOST, otherSite)),
    ).toBeNull();
    const otherHost = await cookieFor('u2', 'evil-bob.test.localhost');
    expect(
      await getSiteViewer(SITE_ID, headersFor(SITE_HOST, otherHost)),
    ).toBeNull();
    expect(
      await getSiteViewer(SITE_ID, headersFor(SITE_HOST, 'garbage')),
    ).toBeNull();
    // A site-host cookie replayed on the cloud host does not identify anyone.
    const siteCookie = await cookieFor('u2');
    expect(
      await getSiteViewer(SITE_ID, headersFor(CLOUD, siteCookie)),
    ).toBeNull();
    expect(await getSiteViewer(SITE_ID, headersFor(CLOUD), {})).toBeNull();
    expect(await getSiteViewer(SITE_ID, new Headers())).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('role is null for a non-member, lapsed on an unpaid site, owner for site.userId', async () => {
    findUnique.mockResolvedValue(row());
    expect(
      await getSiteViewer(SITE_ID, headersFor(CLOUD), session('stranger')),
    ).toEqual({ userId: 'stranger', role: null });

    findUnique.mockResolvedValue(
      row([{ userId: 'u3', role: 'EDITOR' }], 'FREE'),
    );
    expect(
      await getSiteViewer(SITE_ID, headersFor(CLOUD), session('u3')),
    ).toEqual({ userId: 'u3', role: 'lapsed' });

    findUnique.mockResolvedValue(row([], 'FREE'));
    expect(
      await getSiteViewer(SITE_ID, headersFor(CLOUD), session('owner-1')),
    ).toEqual({ userId: 'owner-1', role: 'owner' });

    findUnique.mockResolvedValue(null);
    expect(
      await getSiteViewer(SITE_ID, headersFor(CLOUD), session('u4')),
    ).toEqual({ userId: 'u4', role: null });
  });

  it('memoises per siteId:userId within one cache', async () => {
    findUnique.mockResolvedValue(row([{ userId: 'u1', role: 'COMMENTER' }]));
    const cache: SiteViewerCache = new Map();
    const opts = { ...session('u1'), cache };
    const [a, b] = await Promise.all([
      getSiteViewer(SITE_ID, headersFor(CLOUD), opts),
      getSiteViewer(SITE_ID, headersFor(CLOUD), opts),
    ]);
    expect(a).toEqual({ userId: 'u1', role: 'commenter' });
    expect(b).toEqual(a);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(cache.has(`${SITE_ID}:u1`)).toBe(true);
    await getSiteViewer('site-2', headersFor(CLOUD), opts);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });
});
