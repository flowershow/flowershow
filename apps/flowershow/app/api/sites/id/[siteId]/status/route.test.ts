import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mocks must be declared before the imports they affect (vi.mock is hoisted)

vi.mock('@/lib/cli-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cli-auth')>()),
  // Anonymous public caller (no token) — the branch that could leak paths.
  validateAccessToken: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/server/db', () => ({
  default: {
    site: { findUnique: vi.fn() },
    publish: { findFirst: vi.fn() },
    publishFile: { findMany: vi.fn() },
  },
}));

vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  }),
}));

import {
  ANONYMOUS_USER_ID,
  generateSiteClaimToken,
} from '@/lib/anonymous-user';
import { validateAccessToken } from '@/lib/cli-auth';
import prisma from '@/server/db';
import { GET } from './route';

const findUnique = prisma.site.findUnique as ReturnType<typeof vi.fn>;
const publishFindFirst = prisma.publish.findFirst as ReturnType<typeof vi.fn>;
const publishFileFindMany = prisma.publishFile.findMany as ReturnType<
  typeof vi.fn
>;

function makeReq(token?: string, query = ''): NextRequest {
  return new NextRequest(
    `http://localhost/api/sites/id/site-1/status${query}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
}

function makeParams() {
  return { params: Promise.resolve({ siteId: 'site-1' }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  publishFindFirst.mockResolvedValue({ id: 'pub-1', legacy: false });
  // A failed publish whose file paths must not leak on a PASSWORD site.
  publishFileFindMany.mockResolvedValue([
    { id: 'f1', path: 'secret/notes.md', status: 'error', error: 'boom' },
  ]);
});

describe('GET /api/sites/id/:siteId/status — anonymous error branch', () => {
  it('hides failing file paths for a PASSWORD site (coarse status only)', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'owner-1',
      privacyMode: 'PASSWORD',
    });

    const res = await GET(makeReq(), makeParams());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ status: 'error' });
    expect(body).not.toHaveProperty('errors');
  });

  it('exposes failing file paths for a public site', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'owner-1',
      privacyMode: 'PUBLIC',
    });

    const res = await GET(makeReq(), makeParams());

    const body = await res.json();
    expect(body.status).toBe('error');
    expect(body.errors).toEqual([{ path: 'secret/notes.md', error: 'boom' }]);
  });

  // Production, 2026-11-18: 101 files never reached storage and expired, yet
  // the status said complete with 0 failed.
  it('reports expired files as failed', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'owner-1',
      privacyMode: 'PUBLIC',
    });
    publishFileFindMany.mockResolvedValue([
      { id: 'f1', path: 'a.md', status: 'success', error: null },
      { id: 'f2', path: 'b.md', status: 'expired', error: 'Never received' },
    ]);

    const body = await (await GET(makeReq(), makeParams())).json();

    expect(body.status).toBe('error');
    expect(body.errors).toEqual([{ path: 'b.md', error: 'Never received' }]);
  });

  it('is still pending when only skipped files are recorded', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'owner-1',
      privacyMode: 'PUBLIC',
    });
    publishFileFindMany.mockResolvedValue([
      {
        id: 'f1',
        path: '.env',
        status: 'canceled',
        error: 'Skipped by default',
      },
    ]);

    const body = await (await GET(makeReq(), makeParams())).json();

    expect(body).toEqual({ status: 'pending' });
  });
});

describe('GET /api/sites/id/:siteId/status — claim token', () => {
  const ANON_OWNER = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
  const anonSite = {
    id: 'site-1',
    userId: ANONYMOUS_USER_ID,
    anonymousOwnerId: ANON_OWNER,
    expiresAt: new Date(Date.now() + 86400000),
    privacyMode: 'PUBLIC',
  };

  it('returns the detailed status for its own anonymous site', async () => {
    findUnique.mockResolvedValue(anonSite);

    const res = await GET(
      makeReq(generateSiteClaimToken('site-1', ANON_OWNER)),
      makeParams(),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.siteId).toBe('site-1');
    expect(body.status).toBe('error');
    expect(body.files).toEqual({ total: 1, pending: 0, success: 0, failed: 1 });
    expect(body.blobs).toHaveLength(1);
    expect(validateAccessToken).not.toHaveBeenCalled();
  });

  it('reports the publish given in publishId (fl --anon)', async () => {
    findUnique.mockResolvedValue(anonSite);

    const res = await GET(
      makeReq(generateSiteClaimToken('site-1', ANON_OWNER), '?publishId=pub-0'),
      makeParams(),
    );

    expect(res.status).toBe(200);
    expect(publishFindFirst.mock.calls[0]![0].where).toEqual({
      siteId: 'site-1',
      id: 'pub-0',
    });
  });

  it('returns 403 for a claim token issued for a different site', async () => {
    findUnique.mockResolvedValue(anonSite);

    const res = await GET(
      makeReq(generateSiteClaimToken('site-2', ANON_OWNER)),
      makeParams(),
    );

    expect(res.status).toBe(403);
    expect(publishFindFirst).not.toHaveBeenCalled();
  });

  it('returns 410 for an expired anonymous site', async () => {
    findUnique.mockResolvedValue({
      ...anonSite,
      expiresAt: new Date(Date.now() - 1000),
    });

    const res = await GET(
      makeReq(generateSiteClaimToken('site-1', ANON_OWNER)),
      makeParams(),
    );

    expect(res.status).toBe(410);
  });

  it('keeps the public response when no token is sent', async () => {
    findUnique.mockResolvedValue(anonSite);

    const res = await GET(makeReq(), makeParams());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).not.toHaveProperty('siteId');
    expect(body.status).toBe('error');
  });
});

describe('GET /api/sites/id/:siteId/status — publishId', () => {
  const site = (privacyMode: string) => ({
    id: 'site-1',
    userId: 'owner-1',
    plan: 'FREE',
    members: [],
    privacyMode,
  });

  it('reports the given publish, looked up within the site', async () => {
    vi.mocked(validateAccessToken).mockResolvedValueOnce({ userId: 'owner-1' });
    findUnique.mockResolvedValue(site('PUBLIC'));
    publishFindFirst.mockResolvedValue({ id: 'pub-0', legacy: false });

    const res = await GET(makeReq('t', '?publishId=pub-0'), makeParams());

    expect(res.status).toBe(200);
    expect(publishFindFirst.mock.calls[0]![0].where).toEqual({
      siteId: 'site-1',
      id: 'pub-0',
    });
    expect(publishFileFindMany.mock.calls[0]![0].where).toEqual({
      publishId: 'pub-0',
    });
  });

  it('is a 404 when the site has no such publish', async () => {
    vi.mocked(validateAccessToken).mockResolvedValueOnce({ userId: 'owner-1' });
    findUnique.mockResolvedValue(site('PUBLIC'));
    publishFindFirst.mockResolvedValue(null);

    const res = await GET(makeReq('t', '?publishId=other-site'), makeParams());

    expect(res.status).toBe(404);
    expect(publishFileFindMany).not.toHaveBeenCalled();
  });

  it('reports the newest publish without it', async () => {
    findUnique.mockResolvedValue(site('PUBLIC'));
    await GET(makeReq(), makeParams());
    expect(publishFindFirst.mock.calls[0]![0]).toMatchObject({
      where: { siteId: 'site-1' },
      orderBy: { startedAt: 'desc' },
    });
    expect(publishFindFirst.mock.calls[0]![0].where).not.toHaveProperty('id');
  });

  it('refuses an empty id', async () => {
    findUnique.mockResolvedValue(site('PUBLIC'));
    const res = await GET(makeReq(undefined, '?publishId='), makeParams());
    expect(res.status).toBe(400);
  });

  // The public answer has no list of files and counts cancelled ones as done:
  // fl would take it for its own success when its login lapses mid-wait.
  it('needs a valid login', async () => {
    findUnique.mockResolvedValue(site('PUBLIC'));
    const res = await GET(makeReq(undefined, '?publishId=pub-1'), makeParams());
    expect(res.status).toBe(401);
    expect(publishFindFirst).not.toHaveBeenCalled();
  });
});

describe('GET /api/sites/id/:siteId/status — editors', () => {
  const siteFor = (
    plan: string,
    members: { userId: string; role: string }[],
  ) => ({
    id: 'site-1',
    userId: 'owner-1',
    plan,
    members,
    privacyMode: 'PUBLIC',
  });

  beforeEach(() => {
    vi.mocked(validateAccessToken).mockResolvedValue({ userId: 'ed-1' });
  });

  it('gives an editor of a Premium site the detailed status', async () => {
    findUnique.mockResolvedValue(
      siteFor('PREMIUM', [{ userId: 'ed-1', role: 'ADMIN' }]),
    );
    const res = await GET(makeReq('fs_pat_x'), makeParams());
    expect(res.status).toBe(200);
    expect((await res.json()).siteId).toBe('site-1');
  });

  it('refuses an editor of a FREE site with premium_required', async () => {
    findUnique.mockResolvedValue(
      siteFor('FREE', [{ userId: 'ed-1', role: 'ADMIN' }]),
    );
    const res = await GET(makeReq('fs_pat_x'), makeParams());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('premium_required');
  });

  it('refuses a removed editor with forbidden', async () => {
    findUnique.mockResolvedValue(siteFor('PREMIUM', []));
    const res = await GET(makeReq('fs_pat_x'), makeParams());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('forbidden');
  });
});
