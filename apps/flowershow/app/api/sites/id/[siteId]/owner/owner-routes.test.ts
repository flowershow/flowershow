// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
vi.mock('@/server/db', () => ({
  default: { site: { findUnique: vi.fn() } },
}));
vi.mock('@/lib/site-owner-code', () => ({
  createOwnerCode: vi.fn(),
  consumeOwnerCode: vi.fn(),
}));

import { getServerSession } from 'next-auth';
import { consumeOwnerCode, createOwnerCode } from '@/lib/site-owner-code';
import {
  ownerCookieName,
  signOwnerToken,
  stateCookieName,
} from '@/lib/site-owner-session';
import prisma from '@/server/db';
import { GET as authorize } from './authorize/route';
import { GET as callback } from './callback/route';
import { GET as me } from './me/route';
import { POST as signout } from './signout/route';

const session = getServerSession as ReturnType<typeof vi.fn>;
const siteFind = prisma.site.findUnique as ReturnType<typeof vi.fn>;
const createCode = createOwnerCode as ReturnType<typeof vi.fn>;
const consumeCode = consumeOwnerCode as ReturnType<typeof vi.fn>;

const CLOUD = 'cloud.test.localhost';
const SITE_HOST = 'notes-alice.test.localhost';
const STATE = 'state-0123456789abcdef';
const SITE = {
  id: 'site-1',
  userId: 'owner-1',
  subdomain: 'notes-alice',
  customDomain: null as string | null,
  customDomainLiveAt: null as Date | null,
  plan: 'FREE' as 'FREE' | 'PREMIUM',
  members: [] as { userId: string; role?: string }[],
};
const EDITED = {
  ...SITE,
  plan: 'PREMIUM' as const,
  members: [{ userId: 'ed-1', role: 'ADMIN' }],
};
const CANNOT_MANAGE = 'You are signed in, but you cannot manage this site.';
const params = (siteId = 'site-1') => ({
  params: Promise.resolve({ siteId }),
});
const get = (host: string, path: string, cookie?: string) =>
  new NextRequest(`http://${host}${path}`, {
    headers: { host, ...(cookie ? { cookie } : {}) },
  });
const STATE_COOKIE = `${stateCookieName()}=${STATE}`;

beforeEach(() => {
  vi.clearAllMocks();
  siteFind.mockResolvedValue(SITE);
  session.mockResolvedValue({ user: { id: 'owner-1' } });
  createCode.mockResolvedValue('the-code');
  consumeCode.mockResolvedValue('owner-1');
});

describe('GET owner/authorize (cloud)', () => {
  const base = '/api/sites/id/site-1/owner/authorize?return=%2Fnotes%2Fdraft';
  const path = `${base}&state=${STATE}&host=${SITE_HOST}`;
  // Started on a host that is not one of the site's (or an old client): no host.
  const noHostPath = `${base}&state=${STATE}`;
  const callbackOn = (host: string) =>
    `http://${host}/_flowershow/site/callback?code=the-code&state=${STATE}&return=%2Fnotes%2Fdraft`;

  it('sends the owner back to the site host with a one-time code', async () => {
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(createCode).toHaveBeenCalledWith('site-1', 'owner-1');
  });

  it('uses the custom domain once it is live', async () => {
    siteFind.mockResolvedValue({
      ...SITE,
      customDomain: 'notes.example.com',
      customDomainLiveAt: new Date('2026-01-01T00:00:00Z'),
    });
    const res = await authorize(get(CLOUD, noHostPath), params());
    expect(res.headers.get('location')).toBe(callbackOn('notes.example.com'));
  });

  it('uses the site host while the custom domain is pending', async () => {
    siteFind.mockResolvedValue({ ...SITE, customDomain: 'notes.example.com' });
    const res = await authorize(get(CLOUD, noHostPath), params());
    expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
  });

  it('authorize sends the callback to the starting host when it is one of the site’s hosts', async () => {
    siteFind.mockResolvedValue({ ...SITE, customDomain: 'Notes.Example.com' });
    // Not live yet: getSiteOwnOrigin would say the subdomain, but sign-in
    // started on the custom domain, where the state cookie is.
    const onCustom = await authorize(
      get(CLOUD, `${base}&state=${STATE}&host=notes.example.com`),
      params(),
    );
    expect(onCustom.headers.get('location')).toBe(
      callbackOn('notes.example.com'),
    );

    // A host that is not the site's never receives the code.
    for (const evil of ['evil.example', 'evil-bob.test.localhost', '']) {
      const res = await authorize(
        get(CLOUD, `${base}&state=${STATE}&host=${encodeURIComponent(evil)}`),
        params(),
      );
      expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
    }
  });

  it('authorize carries state and host through login and to the callback', async () => {
    session.mockResolvedValue(null);
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location')!);
    expect(location.host).toBe(CLOUD);
    expect(location.pathname).toBe('/login');
    const callbackUrl = location.searchParams.get('callbackUrl')!;
    expect(callbackUrl).toBe(path);
    expect(callbackUrl).toContain(`state=${STATE}`);
    expect(createCode).not.toHaveBeenCalled();

    // Back from login, signed in: the code goes to the starting host with the state.
    session.mockResolvedValue({ user: { id: 'owner-1' } });
    const back = await authorize(get(CLOUD, callbackUrl), params());
    const to = new URL(back.headers.get('location')!);
    expect(to.host).toBe(SITE_HOST);
    expect(to.searchParams.get('state')).toBe(STATE);
  });

  it('authorize without a valid state restarts at the site’s own signin', async () => {
    for (const bad of ['', '&state=short', `&state=${STATE}%26x%3D1`]) {
      const res = await authorize(get(CLOUD, `${base}${bad}`), params());
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(
        `http://${SITE_HOST}/_flowershow/site/signin?return=%2Fnotes%2Fdraft`,
      );
    }
    expect(createCode).not.toHaveBeenCalled();
  });

  it('authorize issues a code to any signed-in account: viewer, lapsed member and stranger alike', async () => {
    const cases: [string, typeof SITE][] = [
      ['ed-1', { ...EDITED, members: [{ userId: 'ed-1', role: 'VIEWER' }] }],
      ['ed-1', { ...EDITED, members: [{ userId: 'ed-1', role: 'COMMENTER' }] }],
      ['ed-1', { ...EDITED, plan: 'FREE' }], // lapsed
      ['mallory', EDITED], // stranger
    ];
    for (const [userId, site] of cases) {
      createCode.mockClear();
      session.mockResolvedValue({ user: { id: userId } });
      siteFind.mockResolvedValue(site);
      const res = await authorize(get(CLOUD, path), params());
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
      expect(createCode).toHaveBeenCalledWith('site-1', userId);
    }
  });

  it('authorize admits every signed-in account', async () => {
    session.mockResolvedValue({ user: { id: 'ed-1' } });
    for (const role of ['ADMIN', 'EDITOR', 'COMMENTER', 'VIEWER']) {
      siteFind.mockResolvedValue({
        ...EDITED,
        members: [{ userId: 'ed-1', role }],
      });
      const res = await authorize(get(CLOUD, path), params());
      expect(res.status).toBe(302);
    }
    expect(createCode).toHaveBeenCalledTimes(4);
  });

  it('authorize still refuses a site that does not exist', async () => {
    siteFind.mockResolvedValue(null);
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(CANNOT_MANAGE);
    expect(createCode).not.toHaveBeenCalled();
  });

  it('404s for a site with no address to sign in to', async () => {
    siteFind.mockResolvedValue({ ...SITE, subdomain: '' });
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(404);
    expect(createCode).not.toHaveBeenCalled();
  });

  it.each(['https://evil.com', '//evil.com', '/\\evil.com'])(
    'never forwards an absolute return (%s)',
    async (evil) => {
      const res = await authorize(
        get(
          CLOUD,
          `/api/sites/id/site-1/owner/authorize?return=${encodeURIComponent(evil)}&state=${STATE}`,
        ),
        params(),
      );
      const location = new URL(res.headers.get('location')!);
      expect(location.host).toBe(SITE_HOST);
      expect(location.searchParams.get('return')).toBe('/');
    },
  );

  it('moves to the cloud host when called on another host', async () => {
    const res = await authorize(get(SITE_HOST, path), params());
    const location = new URL(res.headers.get('location')!);
    expect(location.host).toBe(CLOUD);
    expect(location.searchParams.get('state')).toBe(STATE);
    expect(location.searchParams.get('host')).toBe(SITE_HOST);
    expect(session).not.toHaveBeenCalled();
    expect(createCode).not.toHaveBeenCalled();
  });
});

describe('GET owner/callback (site host)', () => {
  const path = `/_flowershow/site/callback?code=the-code&state=${STATE}&return=%2Fnotes`;

  it('callback sets the site cookie for any account and clears the state cookie', async () => {
    for (const userId of ['owner-1', 'ed-1', 'stranger']) {
      consumeCode.mockResolvedValue(userId);
      const res = await callback(get(SITE_HOST, path, STATE_COOKIE), params());
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/notes');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      const [site, state] = res.headers.getSetCookie();
      expect(site).toMatch(new RegExp(`^${ownerCookieName()}=`));
      expect(site).toContain('HttpOnly');
      expect(site).toContain('SameSite=Lax');
      expect(site).toContain('Path=/');
      expect(site).toContain(`Max-Age=${7 * 24 * 3600}`);
      expect(site).not.toMatch(/domain=/i);
      expect(state).toMatch(new RegExp(`^${stateCookieName()}=;`));
      expect(state).toContain('Max-Age=0');
      expect(state).toContain('Path=/');
      expect(state).not.toMatch(/domain=/i);
    }
    expect(consumeCode).toHaveBeenCalledWith('the-code', 'site-1');
  });

  it('callback refuses a missing or mismatched state cookie and sets no site cookie', async () => {
    const cases: [string, string | undefined][] = [
      [path, undefined], // no cookie: a link opened in a browser that did not start sign-in
      [path, `${stateCookieName()}=other-state-0123456789`],
      [path.replace(`&state=${STATE}`, ''), STATE_COOKIE], // no state param
      [path.replace(`&state=${STATE}`, '&state='), `${stateCookieName()}=`],
    ];
    for (const [p, cookie] of cases) {
      const res = await callback(get(SITE_HOST, p, cookie), params());
      expect(res.status).toBe(400);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    expect(consumeCode).not.toHaveBeenCalled();
  });

  it('rejects an expired, used or wrong-site code', async () => {
    consumeCode.mockResolvedValue(null);
    const res = await callback(get(SITE_HOST, path, STATE_COOKIE), params());
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('callback sets the cookie; me then reports role null', async () => {
    consumeCode.mockResolvedValue('former-owner');
    const res = await callback(get(SITE_HOST, path, STATE_COOKIE), params());
    expect(res.status).toBe(303);
    const siteCookie = res.headers.getSetCookie()[0]!.split(';')[0];
    const status = await me(
      get(SITE_HOST, '/_flowershow/site/me', siteCookie),
      params(),
    );
    expect(await status.json()).toEqual({
      isOwner: false,
      role: null,
      canComment: false,
    });
  });

  it("refuses to set the cookie on a host that isn't the site's own", async () => {
    const res = await callback(
      get('evil-bob.test.localhost', path, STATE_COOKIE),
      params(),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(consumeCode).not.toHaveBeenCalled();
  });

  it('offers a retry that starts sign-in again', async () => {
    const res = await callback(get(SITE_HOST, path), params());
    expect(await res.text()).toContain(
      'href="/_flowershow/site/signin?return=%2Fnotes"',
    );
  });

  it.each(['https://evil.com', '//evil.com', '/\\evil.com'])(
    'never redirects off the site (%s)',
    async (evil) => {
      const res = await callback(
        get(
          SITE_HOST,
          `/_flowershow/site/callback?code=c&state=${STATE}&return=${encodeURIComponent(evil)}`,
          STATE_COOKIE,
        ),
        params(),
      );
      expect(res.headers.get('location')).toBe('/');
    },
  );
});

describe('GET owner/me', () => {
  const cookieFor = async (
    userId: string,
    siteId = 'site-1',
    host = SITE_HOST,
  ) => `${ownerCookieName()}=${await signOwnerToken({ siteId, userId, host })}`;
  const NOBODY = { isOwner: false, role: null, canComment: false };
  const meAs = async (userId: string) =>
    (
      await me(
        get(SITE_HOST, '/_flowershow/site/me', await cookieFor(userId)),
        params(),
      )
    ).json();

  it('is false for an anonymous visitor, and never cached', async () => {
    const res = await me(get(SITE_HOST, '/_flowershow/owner/me'), params());
    expect(await res.json()).toEqual(NOBODY);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('is true with a valid owner cookie', async () => {
    expect(await meAs('owner-1')).toEqual({
      isOwner: true,
      role: 'owner',
      canComment: true,
    });
  });

  it('me reports role and canComment: viewer {false, viewer, false}; commenter canComment; editor isOwner; stranger role null', async () => {
    const as = (role: string) =>
      siteFind.mockResolvedValue({
        ...EDITED,
        members: [{ userId: 'ed-1', role }],
      });
    as('VIEWER');
    expect(await meAs('ed-1')).toEqual({
      isOwner: false,
      role: 'viewer',
      canComment: false,
    });
    as('COMMENTER');
    expect(await meAs('ed-1')).toEqual({
      isOwner: false,
      role: 'commenter',
      canComment: true,
    });
    as('EDITOR');
    expect(await meAs('ed-1')).toEqual({
      isOwner: true,
      role: 'editor',
      canComment: true,
    });
    siteFind.mockResolvedValue({ ...EDITED, members: [] });
    expect(await meAs('stranger')).toEqual(NOBODY);
  });

  it('me reports role null for a lapsed member', async () => {
    siteFind.mockResolvedValue({ ...EDITED, plan: 'FREE' });
    expect(await meAs('ed-1')).toEqual(NOBODY);
  });

  it('is false for a cookie minted for another site', async () => {
    const res = await me(
      get(
        SITE_HOST,
        '/_flowershow/owner/me',
        await cookieFor('owner-1', 'site-2'),
      ),
      params(),
    );
    expect(await res.json()).toEqual(NOBODY);
  });

  it('is false for a cookie minted for another host', async () => {
    const res = await me(
      get(
        SITE_HOST,
        '/_flowershow/owner/me',
        await cookieFor('owner-1', 'site-1', 'notes.example.com'),
      ),
      params(),
    );
    expect(await res.json()).toEqual(NOBODY);
  });

  it('is false for a forged cookie value', async () => {
    const res = await me(
      get(
        SITE_HOST,
        '/_flowershow/owner/me',
        `${ownerCookieName()}=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvd25lci0xIn0.forged`,
      ),
      params(),
    );
    expect(await res.json()).toEqual(NOBODY);
  });

  it('is false once the site has a different owner', async () => {
    siteFind.mockResolvedValue({ ...SITE, userId: 'new-owner' });
    expect(await meAs('owner-1')).toEqual(NOBODY);
  });
});

describe('GET owner/me (editors)', () => {
  it('me is true for an editor cookie and false after removal', async () => {
    const token = await signOwnerToken({
      siteId: 'site-1',
      userId: 'ed-1',
      host: SITE_HOST,
    });
    const cookie = `${ownerCookieName()}=${token}`;
    siteFind.mockResolvedValue(EDITED);
    const before = await me(
      get(SITE_HOST, '/_flowershow/owner/me', cookie),
      params(),
    );
    expect((await before.json()).isOwner).toBe(true);
    expect(siteFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'site-1' },
        select: expect.objectContaining({
          members: {
            where: { userId: 'ed-1' },
            select: { userId: true, role: true },
          },
        }),
      }),
    );

    siteFind.mockResolvedValue({ ...EDITED, members: [] });
    const after = await me(
      get(SITE_HOST, '/_flowershow/owner/me', cookie),
      params(),
    );
    expect((await after.json()).isOwner).toBe(false);
  });
});

describe('POST owner/signout', () => {
  it('clears the cookie', async () => {
    const res = await signout();
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(new RegExp(`^${ownerCookieName()}=;`));
    expect(cookie).toMatch(/Max-Age=0/i);
  });
});
