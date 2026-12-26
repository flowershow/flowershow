import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_HOME_DOMAIN: 'flowershow.app' },
}));
vi.mock('@/lib/cli-auth', () => ({
  checkCliVersion: vi.fn(() => null),
  getClientInfo: vi.fn(() => ({ client_type: 'cli', client_version: '1' })),
  validateAccessToken: vi.fn(),
}));
vi.mock('@/lib/site-create-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/site-create-limit')>()),
  siteCreateAllowed: vi.fn(),
}));
vi.mock('@/lib/new-account', () => ({ startedPublishing: vi.fn() }));
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));
vi.mock('@/lib/typesense', () => ({
  createSiteCollection: vi.fn(),
  deleteSiteCollection: vi.fn(),
}));
vi.mock('@/server/db', () => ({
  default: {
    site: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    user: { findUnique: vi.fn() },
    blob: { deleteMany: vi.fn() },
  },
}));

import { validateAccessToken } from '@/lib/cli-auth';
import { startedPublishing } from '@/lib/new-account';
import { siteCreateAllowed } from '@/lib/site-create-limit';
import prisma from '@/server/db';
import { ListSitesResponseSchema } from '@flowershow/api-contract';
import { GET, POST } from './route';

const allowed = siteCreateAllowed as ReturnType<typeof vi.fn>;
const findFirst = prisma.site.findFirst as ReturnType<typeof vi.fn>;
const create = prisma.site.create as ReturnType<typeof vi.fn>;
const update = prisma.site.update as ReturnType<typeof vi.fn>;

const row = {
  id: 's1',
  projectName: 'docs',
  subdomain: 'docs',
  customDomain: null,
  userId: 'u1',
  createdAt: new Date(),
};

function req(body: unknown) {
  return new NextRequest('http://localhost/api/sites', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  (validateAccessToken as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: 'u1',
  });
  (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
    username: 'rufus',
    email: null,
    name: 'R',
  });
  findFirst.mockResolvedValue(null);
  create.mockResolvedValue(row);
  update.mockResolvedValue(row);
  allowed.mockResolvedValue(true);
});

describe('POST /api/sites rate limit', () => {
  it('creates and counts a hit for a new site', async () => {
    const res = await POST(req({ projectName: 'docs' }));
    expect(res.status).toBe(201);
    expect(allowed).toHaveBeenCalledWith('u1');
    expect(create).toHaveBeenCalled();
    expect(startedPublishing).toHaveBeenCalledWith('u1');
  });

  it('returns 429 rate_limited with the message and does not create', async () => {
    allowed.mockResolvedValue(false);
    const res = await POST(req({ projectName: 'docs' }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: 'rate_limited',
      message:
        "You've created 20 sites in the last hour. Try again later, or get in touch if you need more.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('does not count a name conflict (409)', async () => {
    findFirst.mockResolvedValue(row);
    const res = await POST(req({ projectName: 'docs' }));
    expect(res.status).toBe(409);
    expect(allowed).not.toHaveBeenCalled();
  });

  it('does not count a validation failure (400)', async () => {
    const res = await POST(req({}));
    expect(res.status).toBe(400);
    expect(allowed).not.toHaveBeenCalled();
  });

  it('does not count overwrite=true', async () => {
    findFirst.mockResolvedValue(row);
    allowed.mockResolvedValue(false);
    const res = await POST(req({ projectName: 'docs', overwrite: true }));
    expect(res.status).toBe(200);
    expect(startedPublishing).not.toHaveBeenCalled();
    expect(allowed).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});

describe('POST /api/sites overwrite of a site that syncs from GitHub', () => {
  const ghRow = {
    ...row,
    ghRepository: 'alice/notes',
    installationRepositoryId: null,
  };

  it('refuses with 409 github_sync_conflict and deletes nothing', async () => {
    findFirst.mockResolvedValue(ghRow);
    const res = await POST(req({ projectName: 'docs', overwrite: true }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('github_sync_conflict');
    expect(prisma.blob.deleteMany).not.toHaveBeenCalled();
  });

  it('overwrites when the client opts in', async () => {
    findFirst.mockResolvedValue(ghRow);
    const res = await POST(
      new NextRequest('http://localhost/api/sites', {
        method: 'POST',
        body: JSON.stringify({ projectName: 'docs', overwrite: true }),
        headers: { 'X-Flowershow-Allow-GitHub-Sync-Overwrite': 'true' },
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.blob.deleteMany).toHaveBeenCalled();
  });
});

describe('GET /api/sites', () => {
  it('lists only owned sites by default', async () => {
    const d = new Date(0);
    (validateAccessToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      userId: 'ada-1',
    });
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      username: 'ada',
    });
    (prisma.site.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 's1',
        projectName: 'mine',
        subdomain: 'mine-ada',
        customDomain: null,
        createdAt: d,
        updatedAt: d,
        _count: { blobs: 1 },
        userId: 'ada-1',
        plan: 'FREE',
        members: [],
        user: { username: 'ada' },
      },
    ]);
    const res = await GET(
      new NextRequest('http://localhost/api/sites', { method: 'GET' }),
    );
    const json = await res.json();
    expect(prisma.site.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'ada-1', previewPrNumber: null },
      }),
    );
    expect(json.sites.map((s: any) => [s.role, s.owner.username])).toEqual([
      ['owner', 'ada'],
    ]);
    expect(ListSitesResponseSchema.safeParse(json).success).toBe(true);
  });

  it.each(['1', 'yes'])('rejects includeShared=%s with 400', async (v) => {
    (validateAccessToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      userId: 'ada-1',
    });
    const res = await GET(
      new NextRequest(`http://localhost/api/sites?includeShared=${v}`, {
        method: 'GET',
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('bad_request');
  });

  it('treats includeShared=false like the default', async () => {
    (validateAccessToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      userId: 'ada-1',
    });
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      username: 'ada',
    });
    (prisma.site.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const res = await GET(
      new NextRequest('http://localhost/api/sites?includeShared=false', {
        method: 'GET',
      }),
    );
    expect(res.status).toBe(200);
    expect(prisma.site.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'ada-1', previewPrNumber: null },
      }),
    );
  });

  it('with includeShared=true lists owned sites and sites the caller can edit, with role and owner', async () => {
    const d = new Date(0);
    (validateAccessToken as ReturnType<typeof vi.fn>).mockResolvedValue({
      userId: 'ada-1',
    });
    (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      username: 'ada',
    });
    (prisma.site.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 's1',
        projectName: 'mine',
        subdomain: 'mine-ada',
        customDomain: null,
        createdAt: d,
        updatedAt: d,
        _count: { blobs: 1 },
        userId: 'ada-1',
        plan: 'FREE',
        members: [],
        user: { username: 'ada' },
      },
      {
        id: 's2',
        projectName: 'notes',
        subdomain: 'notes-bob',
        customDomain: null,
        createdAt: d,
        updatedAt: d,
        _count: { blobs: 2 },
        userId: 'bob-1',
        plan: 'PREMIUM',
        members: [{ userId: 'ada-1', role: 'ADMIN' }],
        user: { username: 'bob' },
      },
    ]);
    const res = await GET(
      new NextRequest('http://localhost/api/sites?includeShared=true', {
        method: 'GET',
      }),
    );
    const json = await res.json();
    expect(prisma.site.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          previewPrNumber: null,
          OR: [
            { userId: 'ada-1' },
            {
              members: {
                some: { userId: 'ada-1', role: { in: ['ADMIN', 'EDITOR'] } },
              },
            },
          ],
        },
      }),
    );
    expect(
      json.sites.map((s: any) => [
        s.projectName,
        s.role,
        s.access,
        s.owner.username,
      ]),
    ).toEqual([
      ['mine', 'owner', 'owner', 'ada'],
      ['notes', 'editor', 'admin', 'bob'],
    ]);
    expect(ListSitesResponseSchema.safeParse(json).success).toBe(true);
  });

  describe('shared sites with includeShared=true', () => {
    const d = new Date(0);
    const shared = (over: Record<string, unknown>) => ({
      id: 's2',
      projectName: 'notes',
      subdomain: 'notes-bob',
      customDomain: null,
      createdAt: d,
      updatedAt: d,
      _count: { blobs: 2 },
      userId: 'bob-1',
      plan: 'PREMIUM',
      members: [{ userId: 'ada-1', role: 'EDITOR' }],
      user: { username: 'bob' },
      ...over,
    });
    const list = async (rows: unknown[]) => {
      (validateAccessToken as ReturnType<typeof vi.fn>).mockResolvedValue({
        userId: 'ada-1',
      });
      (prisma.user.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
        username: 'ada',
      });
      (prisma.site.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(
        rows,
      );
      const res = await GET(
        new NextRequest('http://localhost/api/sites?includeShared=true', {
          method: 'GET',
        }),
      );
      return res.json();
    };

    it("lists an admin's shared site with role editor and access admin", async () => {
      const json = await list([
        shared({ members: [{ userId: 'ada-1', role: 'ADMIN' }] }),
      ]);
      expect(json.sites[0]).toMatchObject({ role: 'editor', access: 'admin' });
    });

    it('lists an EDITOR row as role editor, access editor', async () => {
      const json = await list([shared({})]);
      expect(json.sites[0]).toMatchObject({ role: 'editor', access: 'editor' });
    });

    it('filters shared sites by publishing roles', async () => {
      await list([]);
      const where = (prisma.site.findMany as ReturnType<typeof vi.fn>).mock
        .calls[0]![0].where;
      expect(where.OR[1].members.some).toEqual({
        userId: 'ada-1',
        role: { in: ['ADMIN', 'EDITOR'] },
      });
    });

    it('leaves out lapsed shared sites', async () => {
      const json = await list([
        shared({
          plan: 'FREE',
          members: [{ userId: 'ada-1', role: 'ADMIN' }],
        }),
      ]);
      expect(json.sites).toEqual([]);
    });

    it('drops viewer, commenter and role-less rows even if the query returns them', async () => {
      const json = await list([
        shared({ members: [{ userId: 'ada-1', role: 'VIEWER' }] }),
        shared({ id: 's3', members: [{ userId: 'ada-1', role: 'COMMENTER' }] }),
        shared({ id: 's4', members: [] }),
      ]);
      expect(json.sites).toEqual([]);
    });
  });
});
