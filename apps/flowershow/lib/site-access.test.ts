import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('jose', () => ({ jwtVerify: vi.fn() }));
vi.mock('@/lib/site-hmac-key', () => ({ siteKeyBytes: vi.fn() }));
vi.mock('@/lib/site-viewer', () => ({ getSiteViewer: vi.fn() }));

import { jwtVerify } from 'jose';
import { SITE_ACCESS_COOKIE_NAME } from '@/lib/const';
import type { SiteRole } from '@/lib/site-authz';
import { getSiteViewer } from '@/lib/site-viewer';
import { hasSiteAccess } from './site-access';

const viewerMock = vi.mocked(getSiteViewer);
const jwtMock = vi.mocked(jwtVerify);

const ctx = { session: null, headers: new Headers() };
const withCookie = {
  session: null,
  headers: new Headers({ cookie: `${SITE_ACCESS_COOKIE_NAME('s')}=tok` }),
};
const site = (privacyMode: string) => ({
  privacyMode,
  tokenVersion: 1,
  userId: 'owner',
});
const as = (role: SiteRole | null) =>
  viewerMock.mockResolvedValue({ userId: 'u', role });
const READERS = ['viewer', 'commenter', 'editor', 'admin', 'owner'] as const;

beforeEach(() => {
  viewerMock.mockReset();
  viewerMock.mockResolvedValue(null);
  jwtMock.mockReset();
  jwtMock.mockRejectedValue(new Error('bad'));
});

describe('hasSiteAccess', () => {
  it('allows PUBLIC and a missing site without looking up a viewer', async () => {
    expect(await hasSiteAccess(site('PUBLIC'), 's', ctx)).toBe(true);
    expect(await hasSiteAccess(null, 's', ctx)).toBe(true);
    expect(viewerMock).not.toHaveBeenCalled();
  });

  it('PASSWORD: the visitor cookie admits; a reader of any role admits without it; lapsed and removed do not', async () => {
    jwtMock.mockResolvedValue({} as never);
    expect(await hasSiteAccess(site('PASSWORD'), 's', withCookie)).toBe(true);
    jwtMock.mockRejectedValue(new Error('bad'));
    expect(await hasSiteAccess(site('PASSWORD'), 's', withCookie)).toBe(false);

    for (const role of READERS) {
      as(role);
      expect(await hasSiteAccess(site('PASSWORD'), 's', ctx)).toBe(true);
    }
    as('lapsed');
    expect(await hasSiteAccess(site('PASSWORD'), 's', ctx)).toBe(false);
    as(null);
    expect(await hasSiteAccess(site('PASSWORD'), 's', ctx)).toBe(false);
  });

  it('MEMBERS: the visitor password cookie never admits', async () => {
    jwtMock.mockResolvedValue({} as never);
    expect(await hasSiteAccess(site('MEMBERS'), 's', withCookie)).toBe(false);
    expect(jwtMock).not.toHaveBeenCalled();
  });

  it('MEMBERS: viewer, commenter, editor, admin and owner read; lapsed, stranger and anonymous do not', async () => {
    for (const role of READERS) {
      as(role);
      expect(await hasSiteAccess(site('MEMBERS'), 's', ctx)).toBe(true);
    }
    as('lapsed');
    expect(await hasSiteAccess(site('MEMBERS'), 's', ctx)).toBe(false);
    as(null);
    expect(await hasSiteAccess(site('MEMBERS'), 's', ctx)).toBe(false);
    viewerMock.mockResolvedValue(null);
    expect(await hasSiteAccess(site('MEMBERS'), 's', ctx)).toBe(false);
  });

  it('an unknown mode is members-only (fails closed for visitors)', async () => {
    jwtMock.mockResolvedValue({} as never);
    expect(await hasSiteAccess(site('WHATEVER'), 's', withCookie)).toBe(false);
    as('viewer');
    expect(await hasSiteAccess(site('WHATEVER'), 's', ctx)).toBe(true);
  });

  it('a failed role lookup means no access (fails closed, never throws)', async () => {
    viewerMock.mockRejectedValue(new Error('db down'));
    await expect(hasSiteAccess(site('MEMBERS'), 's', ctx)).resolves.toBe(false);
    await expect(hasSiteAccess(site('PASSWORD'), 's', ctx)).resolves.toBe(
      false,
    );
    // The visitor cookie still works on a PASSWORD site.
    jwtMock.mockResolvedValue({} as never);
    await expect(
      hasSiteAccess(site('PASSWORD'), 's', withCookie),
    ).resolves.toBe(true);
  });

  it('passes the request cache through to getSiteViewer', async () => {
    const cache = new Map();
    const headers = new Headers({ host: 'x' });
    const session = { user: { id: 'u1' } };
    await hasSiteAccess(site('MEMBERS'), 's', {
      session,
      headers,
      siteViewerCache: cache,
    });
    expect(viewerMock).toHaveBeenCalledWith('s', headers, { session, cache });
    expect(viewerMock.mock.calls[0]![2]!.cache).toBe(cache);
  });
});
