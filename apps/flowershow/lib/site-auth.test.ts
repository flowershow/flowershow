import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: { ANONYMOUS_JWT_SECRET: 'test-secret' } }));
vi.mock('@/server/db', () => ({ default: { site: { findUnique: vi.fn() } } }));
vi.mock('@/lib/cli-auth', () => ({ validateAccessToken: vi.fn() }));

import { validateAccessToken } from '@/lib/cli-auth';
import prisma from '@/server/db';
import { ANONYMOUS_USER_ID, generateSiteClaimToken } from './anonymous-user';
import { authorizeSiteRequest, siteAccessDenied } from './site-auth';

const findUnique = prisma.site.findUnique as ReturnType<typeof vi.fn>;
const validate = validateAccessToken as ReturnType<typeof vi.fn>;
const ANON = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
const future = new Date(Date.now() + 86400000);

function req(token?: string) {
  return new NextRequest('http://localhost/api/sites/id/site-1/sync', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  validate.mockResolvedValue(null);
});

describe('authorizeSiteRequest', () => {
  it('accepts the owner user token', async () => {
    validate.mockResolvedValue({ userId: 'u1' });
    const site = {
      id: 'site-1',
      userId: 'u1',
      plan: 'FREE',
      storageAllowanceBytes: null,
      projectName: 'notes',
    };
    findUnique.mockResolvedValue(site);
    const r = await authorizeSiteRequest(req('fs_pat_x'), 'site-1');
    expect(r).toEqual({ ok: true, kind: 'user', userId: 'u1', site });
  });

  it('accepts a claim token for its own anonymous, unexpired site', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON,
      expiresAt: future,
    });
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-1',
    );
    expect(r).toEqual({ ok: true, kind: 'anon', siteId: 'site-1' });
  });

  it('rejects a claim token for a different site (403)', async () => {
    findUnique.mockResolvedValue({
      id: 'site-2',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON,
      expiresAt: future,
    });
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-2',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(403);
  });

  it('returns 409 claimed when the token’s own site has been claimed', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'u1',
      anonymousOwnerId: null,
      expiresAt: null,
    });
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-1',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(409);
      expect((await r.response.json()).error).toBe('claimed');
    }
  });

  it('rejects a claim token for a different site without touching the DB (403)', async () => {
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-2',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(403);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('rejects a claim token whose anonymous owner does not match (403)', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: 'someone-else',
      expiresAt: future,
    });
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-1',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(403);
  });

  it('returns 410 for an expired anonymous site', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON,
      expiresAt: new Date(Date.now() - 1000),
    });
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-1',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(410);
  });

  it('returns 410 (not 401) when both the JWT and the site have expired', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON,
      expiresAt: new Date(Date.now() - 1000),
    });
    const expiredJwt = jwt.sign(
      { type: 'site_claim', siteId: 'site-1', anonymousUserId: ANON },
      'test-secret',
      { expiresIn: -10 },
    );
    const r = await authorizeSiteRequest(
      req(`fs_claim_${expiredJwt}`),
      'site-1',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(410);
  });

  it('treats an anonymous site without an expiry as expired (410, fail closed)', async () => {
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON,
      expiresAt: null,
    });
    const r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-1',
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(410);
  });

  it('returns 401 with no token and 404 for a missing site', async () => {
    let r = await authorizeSiteRequest(req(), 'site-1');
    expect(!r.ok && r.response.status).toBe(401);
    findUnique.mockResolvedValue(null);
    r = await authorizeSiteRequest(
      req(generateSiteClaimToken('site-1', ANON)),
      'site-1',
    );
    expect(!r.ok && r.response.status).toBe(404);
  });

  it('accepts an editor of a Premium site', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'u1',
      plan: 'PREMIUM',
      members: [{ userId: 'ed-1', role: 'ADMIN' }],
    });
    expect(await authorizeSiteRequest(req('fs_pat_x'), 'site-1')).toEqual(
      expect.objectContaining({ ok: true, kind: 'user', userId: 'ed-1' }),
    );
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          members: {
            where: { userId: 'ed-1' },
            select: { userId: true, role: true },
          },
        }),
      }),
    );
  });

  it('refuses an editor of a FREE site with premium_required', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'u1',
      plan: 'FREE',
      members: [{ userId: 'ed-1', role: 'ADMIN' }],
    });
    const r = await authorizeSiteRequest(req('fs_pat_x'), 'site-1');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(403);
      expect(await r.response.json()).toMatchObject({
        error: 'premium_required',
      });
    }
  });

  it('refuses a removed editor with forbidden', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findUnique.mockResolvedValue({
      id: 'site-1',
      userId: 'u1',
      plan: 'PREMIUM',
      members: [],
    });
    const r = await authorizeSiteRequest(req('fs_pat_x'), 'site-1');
    expect(!r.ok && (await r.response.json()).error).toBe('forbidden');
  });
});

describe('siteAccessDenied', () => {
  it('lapsed admin gets premium_required', async () => {
    const r = siteAccessDenied('lapsed');
    expect(r?.status).toBe(403);
    expect((await r!.json()).error).toBe('premium_required');
    const a = siteAccessDenied('lapsed', 'admin');
    expect(a?.status).toBe(403);
    expect((await a!.json()).error).toBe('premium_required');
  });

  it('owner and admin pass publish and admin', () => {
    for (const role of ['owner', 'admin'] as const) {
      expect(siteAccessDenied(role)).toBeNull();
      expect(siteAccessDenied(role, 'publish')).toBeNull();
      expect(siteAccessDenied(role, 'admin')).toBeNull();
    }
  });

  it('editor passes publish, is refused admin', async () => {
    expect(siteAccessDenied('editor')).toBeNull();
    const r = siteAccessDenied('editor', 'admin');
    expect(r?.status).toBe(403);
    expect(await r!.json()).toEqual({
      error: 'forbidden',
      message: 'Only the site owner or an admin can do this',
    });
  });

  it('viewer and commenter are refused publish', async () => {
    for (const role of ['viewer', 'commenter'] as const) {
      const r = siteAccessDenied(role);
      expect(r?.status).toBe(403);
      expect(await r!.json()).toEqual({
        error: 'forbidden',
        message: 'You do not have access to this site',
      });
    }
  });

  it('no role is refused with forbidden', async () => {
    const r = siteAccessDenied(null, 'admin');
    expect(r?.status).toBe(403);
    expect((await r!.json()).error).toBe('forbidden');
  });
});

describe('authorizeSiteRequest by stored role', () => {
  it.each([
    ['EDITOR', true],
    ['ADMIN', true],
    ['COMMENTER', false],
    ['VIEWER', false],
  ] as const)(
    '%s member of a Premium site: publish allowed = %s',
    async (role, ok) => {
      validate.mockResolvedValue({ userId: 'm-1' });
      findUnique.mockResolvedValue({
        id: 'site-1',
        userId: 'u1',
        plan: 'PREMIUM',
        members: [{ userId: 'm-1', role }],
      });
      const r = await authorizeSiteRequest(req('fs_pat_x'), 'site-1');
      expect(r.ok).toBe(ok);
      if (!r.ok) expect((await r.response.json()).error).toBe('forbidden');
    },
  );
});
