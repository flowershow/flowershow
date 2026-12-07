// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mocks must be declared before the imports they affect (vi.mock is hoisted)

vi.mock('@/lib/cli-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cli-auth')>()),
  validateAccessToken: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/server/db', () => ({
  default: {
    site: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock('@/lib/anonymous-user', () => ({
  ANONYMOUS_USER_ID: 'anon-user-id',
}));

// Pulls in `server-only`, which throws under the unit test environment.
vi.mock('@/lib/db/internal', () => ({
  internalSiteSelect: {},
}));

import { validateAccessToken } from '@/lib/cli-auth';
import prisma from '@/server/db';
import { SiteLookupResponseSchema } from '@flowershow/api-contract';
import { ownerCookieName, signOwnerToken } from '@/lib/site-owner-session';
import { GET } from './route';

function makeRequest(
  username: string,
  projectname: string,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(
    `http://localhost/api/sites/${username}/${projectname}`,
    { headers },
  );
}

function makeParams(username: string, projectname: string) {
  return { params: Promise.resolve({ username, projectname }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  (prisma.site.findFirst as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  (prisma.site.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue(null);
});

describe('GET /api/sites/:username/:projectname — exact name lookup', () => {
  it('looks up a user site by the RAW projectName, preserving capitals + spaces', async () => {
    await GET(
      makeRequest('olayway', 'My Notes'),
      makeParams('olayway', 'My Notes'),
    );

    expect(prisma.site.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          user: { username: 'olayway' },
          projectName: 'My Notes',
        }),
      }),
    );
  });

  it('looks up an anon site by the RAW projectName', async () => {
    await GET(makeRequest('anon', 'My Notes'), makeParams('anon', 'My Notes'));

    expect(prisma.site.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectName: 'My Notes',
          userId: 'anon-user-id',
        }),
      }),
    );
  });

  it('does not slugify — a slug-safe name is matched verbatim', async () => {
    await GET(
      makeRequest('olayway', 'my-notes'),
      makeParams('olayway', 'my-notes'),
    );

    expect(prisma.site.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ projectName: 'my-notes' }),
      }),
    );
  });

  it('does NOT sanitize custom-domain lookups (_domain)', async () => {
    await GET(
      makeRequest('_domain', 'My.Domain.com'),
      makeParams('_domain', 'My.Domain.com'),
    );

    expect(prisma.site.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { customDomain: 'My.Domain.com' },
      }),
    );
    expect(prisma.site.findFirst).not.toHaveBeenCalled();
  });

  it('does NOT sanitize subdomain lookups (_subdomain)', async () => {
    await GET(
      makeRequest('_subdomain', 'my-sub'),
      makeParams('_subdomain', 'my-sub'),
    );

    expect(prisma.site.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { subdomain: 'my-sub' },
      }),
    );
    expect(prisma.site.findFirst).not.toHaveBeenCalled();
  });

  it('flags an unclaimed anonymous site for the middleware (flowershow-ctv)', async () => {
    // The anonymous user's DB username is "anonymous", so only the id is reliable.
    (prisma.site.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'site-anon',
      subdomain: 'abc-anon',
      customDomain: null,
      projectName: 'abc',
      privacyMode: 'PUBLIC',
      tokenVersion: 0,
      isTemporary: true,
      expiresAt: null,
      user: { username: 'anonymous', id: 'anon-user-id' },
    });
    const res = await GET(
      makeRequest('_subdomain', 'abc-anon'),
      makeParams('_subdomain', 'abc-anon'),
    );
    expect((await res.json()).anonymous).toBe(true);
  });

  it('returns 404 for an expired anonymous site on the _subdomain lookup', async () => {
    (prisma.site.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'site-anon',
      subdomain: 'abc-anon',
      projectName: 'abc',
      isTemporary: true,
      expiresAt: new Date(Date.now() - 1000),
      user: { username: 'anon', id: 'anon-user-id' },
    });
    const res = await GET(
      makeRequest('_subdomain', 'abc-anon'),
      makeParams('_subdomain', 'abc-anon'),
    );
    expect(res.status).toBe(404);
  });

  it('returns 404 when no site matches', async () => {
    const res = await GET(
      makeRequest('olayway', 'My Notes'),
      makeParams('olayway', 'My Notes'),
    );
    expect(res.status).toBe(404);
  });

  // An unauthenticated caller may know the site's public hostname, so this
  // endpoint must expose only the allow-listed fields, never internal metadata.
  it('returns only the allow-listed fields to an unauthenticated caller', async () => {
    (prisma.site.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'site-1',
      subdomain: 'my-sub',
      customDomain: null,
      projectName: 'My Notes',
      privacyMode: 'PASSWORD',
      tokenVersion: 3,
      // Internal-only fields that must NOT leak:
      ghRepository: 'owner/secret-repo',
      ghBranch: 'main',
      rootDir: 'notes',
      plan: 'PRO',
      enableComments: true,
      giscusRepoId: 'R_xxx',
      giscusCategoryId: 'DIC_xxx',
      enableSearch: true,
      syntaxMode: 'obsidian',
      installationRepositoryId: 'irid',
      installationRepository: { installationId: 1, repositoryFullName: 'x/y' },
      isTemporary: false,
      expiresAt: null,
      anonymousOwnerId: null,
      accessPasswordHash: 'bcrypt$hash',
      createdAt: new Date(0),
      updatedAt: new Date(0),
      user: { username: 'victim', id: 'user-1' },
    });

    const res = await GET(
      makeRequest('_subdomain', 'my-sub'),
      makeParams('_subdomain', 'my-sub'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toEqual({
      id: 'site-1',
      subdomain: 'my-sub',
      customDomain: null,
      projectName: 'My Notes',
      privacyMode: 'PASSWORD',
      tokenVersion: 3,
      user: { username: 'victim' },
      anonymous: false,
      viewerRole: null,
    });
    for (const leaked of [
      'ghRepository',
      'ghBranch',
      'rootDir',
      'plan',
      'accessPasswordHash',
      'installationRepositoryId',
      'installationRepository',
      'giscusRepoId',
      'isTemporary',
      'expiresAt',
      'createdAt',
    ]) {
      expect(body).not.toHaveProperty(leaked);
    }
    expect(body.user).not.toHaveProperty('id');
  });
});

describe('GET /api/sites/:username/:projectname — authenticated lookup', () => {
  const validate = validateAccessToken as ReturnType<typeof vi.fn>;
  const findFirst = prisma.site.findFirst as ReturnType<typeof vi.fn>;
  const findUnique = prisma.site.findUnique as ReturnType<typeof vi.fn>;
  const BOB_SITE = {
    id: 'site-1',
    subdomain: 'notes-bob',
    customDomain: null,
    projectName: 'notes',
    privacyMode: 'PUBLIC',
    tokenVersion: 0,
    isTemporary: false,
    expiresAt: null,
    userId: 'owner-1',
    user: { id: 'owner-1', username: 'bob' },
    plan: 'PREMIUM',
    members: [{ userId: 'ed-1', role: 'ADMIN' }],
  };
  const EXTENDED = {
    id: 'site-1',
    projectName: 'notes',
    ghRepository: null,
    ghBranch: null,
    customDomain: null,
    subdomain: 'notes-bob',
    rootDir: null,
    plan: 'PREMIUM',
    privacyMode: 'PUBLIC',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    userId: 'owner-1',
    user: { username: 'bob' },
    _count: { blobs: 1 },
    blobs: [{ size: 5 }],
  };

  it('returns extended data to a Premium editor', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue(BOB_SITE);
    findUnique.mockResolvedValue(EXTENDED);
    const res = await GET(
      makeRequest('bob', 'notes'),
      makeParams('bob', 'notes'),
    );
    const json = await res.json();
    expect(json.site.id).toBe('site-1');
    expect(findFirst).toHaveBeenCalledWith(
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

  it('returns only public fields to a removed editor', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue({ ...BOB_SITE, members: [] });
    findUnique.mockResolvedValue(EXTENDED);
    const res = await GET(
      makeRequest('bob', 'notes'),
      makeParams('bob', 'notes'),
    );
    const json = await res.json();
    expect(json).not.toHaveProperty('site');
    expect(json.id).toBe('site-1');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('a lapsed editor gets 403 premium_required', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue({ ...BOB_SITE, plan: 'FREE' });
    const res = await GET(
      makeRequest('bob', 'notes'),
      makeParams('bob', 'notes'),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('premium_required');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('extended response includes role and owner and parses with SiteLookupResponseSchema', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue(BOB_SITE);
    findUnique.mockResolvedValue(EXTENDED);
    const json = await (
      await GET(makeRequest('bob', 'notes'), makeParams('bob', 'notes'))
    ).json();
    expect(json.site.role).toBe('editor');
    expect(json.site.access).toBe('admin');
    expect(json.site.owner).toEqual({ username: 'bob' });
    expect(SiteLookupResponseSchema.safeParse(json).success).toBe(true);
  });

  it('extended response is never cached', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue(BOB_SITE);
    findUnique.mockResolvedValue(EXTENDED);
    const res = await GET(
      makeRequest('bob', 'notes'),
      makeParams('bob', 'notes'),
    );
    expect((await res.json()).site.id).toBe('site-1');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Vary')).toBe('Cookie, x-flowershow-site-host');
  });

  it('admin gets the extended form with role editor and access admin', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue(BOB_SITE);
    findUnique.mockResolvedValue(EXTENDED);
    const json = await (
      await GET(makeRequest('bob', 'notes'), makeParams('bob', 'notes'))
    ).json();
    expect(json.site).toMatchObject({ role: 'editor', access: 'admin' });
  });

  it('an editor gets access editor', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue({
      ...BOB_SITE,
      members: [{ userId: 'ed-1', role: 'EDITOR' }],
    });
    findUnique.mockResolvedValue(EXTENDED);
    const json = await (
      await GET(makeRequest('bob', 'notes'), makeParams('bob', 'notes'))
    ).json();
    expect(json.site).toMatchObject({ role: 'editor', access: 'editor' });
  });

  it('lapsed admin gets 403 premium_required', async () => {
    validate.mockResolvedValue({ userId: 'ed-1' });
    findFirst.mockResolvedValue({ ...BOB_SITE, plan: 'FREE' });
    const res = await GET(
      makeRequest('bob', 'notes'),
      makeParams('bob', 'notes'),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('premium_required');
  });

  it.each(['VIEWER', 'COMMENTER'])(
    '%s gets the public fields only',
    async (role) => {
      validate.mockResolvedValue({ userId: 'ed-1' });
      findFirst.mockResolvedValue({
        ...BOB_SITE,
        members: [{ userId: 'ed-1', role }],
      });
      findUnique.mockResolvedValue(EXTENDED);
      const json = await (
        await GET(makeRequest('bob', 'notes'), makeParams('bob', 'notes'))
      ).json();
      expect(json).not.toHaveProperty('site');
      expect(findUnique).not.toHaveBeenCalled();
    },
  );

  it('still returns extended data to the owner', async () => {
    validate.mockResolvedValue({ userId: 'owner-1' });
    findFirst.mockResolvedValue({ ...BOB_SITE, plan: 'FREE', members: [] });
    findUnique.mockResolvedValue(EXTENDED);
    const res = await GET(
      makeRequest('bob', 'notes'),
      makeParams('bob', 'notes'),
    );
    const json = await res.json();
    expect(json.site.id).toBe('site-1');
    expect(json.site.role).toBe('owner');
    expect(json.site.access).toBe('owner');
  });
});

describe('GET /api/sites/:username/:projectname — viewerRole for the edge gate', () => {
  const validate = validateAccessToken as ReturnType<typeof vi.fn>;
  const findUnique = prisma.site.findUnique as ReturnType<typeof vi.fn>;
  const HOST = 'notes-bob.test.localhost';
  const SITE = {
    id: 'site-1',
    subdomain: 'notes-bob',
    customDomain: null,
    projectName: 'notes',
    privacyMode: 'PASSWORD',
    tokenVersion: 0,
    isTemporary: false,
    expiresAt: null,
    user: { id: 'owner-1', username: 'bob' },
  };
  const AUTHZ = {
    userId: 'owner-1',
    plan: 'PREMIUM',
    planSource: null,
    members: [{ userId: 'reader-1', role: 'VIEWER' }],
  };

  beforeEach(() => {
    validate.mockReset().mockResolvedValue(null);
    findUnique.mockReset();
  });

  async function cookieFor(siteId = 'site-1', host = HOST) {
    const token = await signOwnerToken({ siteId, userId: 'reader-1', host });
    return `${ownerCookieName()}=${token}`;
  }

  async function lookup(headers: Record<string, string>) {
    return GET(
      makeRequest('_subdomain', 'notes-bob', headers),
      makeParams('_subdomain', 'notes-bob'),
    );
  }

  it('returns viewerRole for a valid site cookie forwarded with the site host', async () => {
    findUnique.mockResolvedValueOnce(SITE).mockResolvedValueOnce(AUTHZ);
    const res = await lookup({
      cookie: await cookieFor(),
      'x-flowershow-site-host': HOST,
    });
    expect((await res.json()).viewerRole).toBe('viewer');
    expect(findUnique).toHaveBeenCalledTimes(2);
    expect(findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: 'site-1' } }),
    );
  });

  it('ignores the cookie when the forwarded host is not one of the site’s hosts, or the token is for another site', async () => {
    // Forwarded host is another site's host (and the token was minted for it).
    findUnique.mockResolvedValueOnce(SITE).mockResolvedValueOnce(AUTHZ);
    let res = await lookup({
      cookie: await cookieFor('site-1', 'evil-x.test.localhost'),
      'x-flowershow-site-host': 'evil-x.test.localhost',
    });
    expect((await res.json()).viewerRole).toBeNull();
    expect(findUnique).toHaveBeenCalledTimes(1);

    // Right host, but the token was minted for another site.
    findUnique.mockReset();
    findUnique.mockResolvedValueOnce(SITE).mockResolvedValueOnce(AUTHZ);
    res = await lookup({
      cookie: await cookieFor('site-2'),
      'x-flowershow-site-host': HOST,
    });
    expect((await res.json()).viewerRole).toBeNull();
    expect(findUnique).toHaveBeenCalledTimes(1);

    // A valid cookie without the forwarded host.
    findUnique.mockReset();
    findUnique.mockResolvedValueOnce(SITE).mockResolvedValueOnce(AUTHZ);
    res = await lookup({ cookie: await cookieFor() });
    expect((await res.json()).viewerRole).toBeNull();
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('returns viewerRole null to an anonymous caller and no-store headers', async () => {
    findUnique.mockResolvedValueOnce(SITE);
    const res = await lookup({});
    expect((await res.json()).viewerRole).toBeNull();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Vary')).toBe('Cookie, x-flowershow-site-host');
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('answers 200 with viewerRole null when the role lookup throws', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    findUnique
      .mockResolvedValueOnce(SITE)
      .mockRejectedValueOnce(new Error('db down'));
    const res = await lookup({
      cookie: await cookieFor(),
      'x-flowershow-site-host': HOST,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).viewerRole).toBeNull();
    expect(findUnique).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('site-1'),
      'db down',
    );
    consoleError.mockRestore();
  });

  it('public site: no role query even with a cookie', async () => {
    findUnique
      .mockResolvedValueOnce({ ...SITE, privacyMode: 'PUBLIC' })
      .mockResolvedValueOnce(AUTHZ);
    const res = await lookup({
      cookie: await cookieFor(),
      'x-flowershow-site-host': HOST,
    });
    expect((await res.json()).viewerRole).toBeNull();
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('omits viewerRole for a bearer-token caller', async () => {
    validate.mockResolvedValueOnce({ userId: 'stranger-1' });
    findUnique.mockResolvedValueOnce({
      ...SITE,
      userId: 'owner-1',
      plan: 'PREMIUM',
      members: [],
    });
    const res = await lookup({
      cookie: await cookieFor(),
      'x-flowershow-site-host': HOST,
    });
    const json = await res.json();
    expect(json.id).toBe('site-1');
    expect(json).not.toHaveProperty('viewerRole');
    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
