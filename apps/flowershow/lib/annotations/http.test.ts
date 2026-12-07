import type { SiteMemberRole } from '@prisma/client';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: unknown) => (typeof task === 'function' ? task() : task),
}));
vi.mock('@/lib/cli-auth', () => ({ validateAccessToken: vi.fn() }));
vi.mock('@/lib/site-viewer', () => ({ getSiteViewer: vi.fn() }));
vi.mock('@/server/db', () => ({
  default: { user: { findUnique: vi.fn() } },
}));
vi.mock('@/lib/server-posthog', () => {
  const client = {
    capture: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  return { default: () => client, __esModule: true };
});

import { validateAccessToken } from '@/lib/cli-auth';
import PostHogClient from '@/lib/server-posthog';
import { PREMIUM_REQUIRED_MESSAGE } from '@/lib/site-authz';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';
import {
  authorizeSiteManager,
  authorizeVisitorComment,
  errorResponse,
  track,
} from './http';

const validateToken = validateAccessToken as ReturnType<typeof vi.fn>;
const request = {
  headers: new Headers({ authorization: 'Bearer fs_pat_x' }),
} as NextRequest;
const SITE = {
  id: 'site-1',
  userId: 'owner-1',
  plan: 'FREE' as 'FREE' | 'PREMIUM',
  members: [] as { userId: string; role: SiteMemberRole }[],
};

beforeEach(() => vi.clearAllMocks());

describe('errorResponse', () => {
  it('returns the status with an error code and message', async () => {
    const res = errorResponse(409, 'limit_reached', 'Full');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'limit_reached',
      message: 'Full',
    });
  });
});

describe('authorizeSiteManager', () => {
  it('returns the site and user id for the owner', async () => {
    validateToken.mockResolvedValue({ userId: 'owner-1' });
    expect(
      await authorizeSiteManager(request, 'site-1', async () => SITE),
    ).toEqual({
      site: SITE,
      userId: 'owner-1',
    });
  });

  it('401s on a bad token without loading the site', async () => {
    validateToken.mockResolvedValue(null);
    const loadSite = vi.fn();
    const result = await authorizeSiteManager(request, 'site-1', loadSite);
    expect('response' in result && result.response.status).toBe(401);
    expect(loadSite).not.toHaveBeenCalled();
  });

  it('404s for a missing site and 403s for another user', async () => {
    validateToken.mockResolvedValue({ userId: 'owner-1' });
    const missing = await authorizeSiteManager(
      request,
      'site-1',
      async () => null,
    );
    expect('response' in missing && missing.response.status).toBe(404);
    validateToken.mockResolvedValue({ userId: 'intruder' });
    const other = await authorizeSiteManager(
      request,
      'site-1',
      async () => SITE,
    );
    expect('response' in other && other.response.status).toBe(403);
    expect('response' in other && (await other.response.json()).error).toBe(
      'forbidden',
    );
  });

  it('passes the authenticated userId to loadSite', async () => {
    validateToken.mockResolvedValue({ userId: 'ed-1' });
    const loadSite = vi.fn().mockResolvedValue({
      ...SITE,
      plan: 'PREMIUM',
      members: [{ userId: 'ed-1', role: 'ADMIN' as const }],
    });
    const result = await authorizeSiteManager(request, 'site-1', loadSite);
    expect(loadSite).toHaveBeenCalledWith('ed-1');
    expect('userId' in result && result.userId).toBe('ed-1');
  });

  it("returns premium_required for a lapsed editor's bearer token", async () => {
    validateToken.mockResolvedValue({ userId: 'ed-1' });
    const result = await authorizeSiteManager(request, 'site-1', async () => ({
      ...SITE,
      plan: 'FREE' as const,
      members: [{ userId: 'ed-1', role: 'ADMIN' as const }],
    }));
    if (!('response' in result)) throw new Error('expected a response');
    expect(result.response.status).toBe(403);
    expect(await result.response.json()).toEqual({
      error: 'premium_required',
      message: PREMIUM_REQUIRED_MESSAGE,
    });
  });
});

describe('track', () => {
  it('captures the event and flushes the client', async () => {
    track('site:site-1', 'annotation_created', { siteId: 'site-1' });
    await Promise.resolve();
    const posthog = PostHogClient();
    expect(posthog.capture).toHaveBeenCalledWith({
      distinctId: 'site:site-1',
      event: 'annotation_created',
      properties: { siteId: 'site-1' },
    });
    expect(posthog.shutdown).toHaveBeenCalled();
  });
});

describe('authorizeVisitorComment', () => {
  const viewerMock = getSiteViewer as ReturnType<typeof vi.fn>;
  const userFind = prisma.user.findUnique as ReturnType<typeof vi.fn>;
  const visitorRequest = (
    origin: string | null = 'https://notes.flowershow.me',
  ) =>
    new NextRequest(
      'https://notes.flowershow.me/api/sites/id/site-1/annotations',
      {
        method: 'POST',
        headers: {
          host: 'notes.flowershow.me',
          ...(origin ? { origin } : {}),
        },
      },
    );
  const members = { id: 'site-1', privacyMode: 'MEMBERS' };

  it('is null on PUBLIC and PASSWORD sites', async () => {
    for (const privacyMode of ['PUBLIC', 'PASSWORD']) {
      expect(
        await authorizeVisitorComment(visitorRequest(), {
          id: 'site-1',
          privacyMode,
        }),
      ).toBeNull();
    }
    expect(viewerMock).not.toHaveBeenCalled();
  });

  it('MEMBERS: a viewer gets 403 "Ask for commenter access"; a commenter gets their account name; cross-origin is 403; no viewer is 404', async () => {
    viewerMock.mockResolvedValue(null);
    const none = await authorizeVisitorComment(visitorRequest(), members);
    if (!none || !('response' in none)) throw new Error('expected a response');
    expect(none.response.status).toBe(404);
    expect((await none.response.json()).error).toBe('not_found');

    viewerMock.mockResolvedValue({ userId: 'u-1', role: 'viewer' });
    const viewer = await authorizeVisitorComment(visitorRequest(), members);
    if (!viewer || !('response' in viewer))
      throw new Error('expected a response');
    expect(viewer.response.status).toBe(403);
    expect(await viewer.response.json()).toEqual({
      error: 'forbidden',
      message: 'Ask for commenter access',
    });

    // A cookie whose account no longer reads here is treated like no viewer.
    for (const role of ['lapsed', null]) {
      viewerMock.mockResolvedValue({ userId: 'u-1', role });
      const gone = await authorizeVisitorComment(visitorRequest(), members);
      expect(gone && 'response' in gone && gone.response.status).toBe(404);
    }

    viewerMock.mockResolvedValue({ userId: 'u-2', role: 'commenter' });
    const cross = await authorizeVisitorComment(
      visitorRequest('https://evil.flowershow.me'),
      members,
    );
    if (!cross || !('response' in cross))
      throw new Error('expected a response');
    expect(cross.response.status).toBe(403);
    expect((await cross.response.json()).message).toBe('Cross-origin request');
    const noOrigin = await authorizeVisitorComment(
      visitorRequest(null),
      members,
    );
    expect(noOrigin && 'response' in noOrigin && noOrigin.response.status).toBe(
      403,
    );

    userFind.mockResolvedValue({ name: 'Ada Lovelace', username: 'ada' });
    expect(await authorizeVisitorComment(visitorRequest(), members)).toEqual({
      authorName: 'Ada Lovelace',
    });
    expect(userFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'u-2' } }),
    );
    expect(userFind.mock.calls[0]![0].select).not.toHaveProperty('email');

    userFind.mockResolvedValue({ name: null, username: 'ada' });
    expect(await authorizeVisitorComment(visitorRequest(), members)).toEqual({
      authorName: 'ada',
    });
    userFind.mockResolvedValue({ name: '   ', username: 'ada' });
    expect(await authorizeVisitorComment(visitorRequest(), members)).toEqual({
      authorName: 'ada',
    });
  });
});
