import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));
vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/lib/stripe', () => ({ stripe: {} }));
vi.mock('@/lib/typesense', () => ({ deleteSiteCollection: vi.fn() }));
vi.mock('@/lib/server-posthog', () => {
  const client = {
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  return { default: () => client, __esModule: true };
});
vi.mock('@/lib/domains', () => ({
  addDomainToVercel: vi.fn(),
  removeDomainAndVariantFromVercelProject: vi.fn(),
  validDomainRegex: /./,
}));
vi.mock('@/lib/github', () => ({
  fetchGitHubScopes: vi.fn(),
  fetchGitHubScopeRepositories: vi.fn(),
}));
vi.mock('@/lib/transactional-email', () => ({
  sendTransactionalEmail: vi.fn(),
}));

import { appRouter } from '@/server/api/root';

const ROW = {
  id: 'ann-1',
  siteId: 'site-1',
  path: 'notes/draft.md',
  exact: 'brown fox',
  prefix: '',
  suffix: '',
  startOffset: 10,
  endOffset: 19,
  blobSha: 'sha-a',
  status: 'open',
  resolvedAt: null,
  note: 'Make it red',
  authorName: null,
  createdAt: new Date('2026-10-03T10:00:00.000Z'),
};

function makeDb(
  owner = 'user-1',
  { plan = 'FREE', members = [] as { userId: string; role: string }[] } = {},
) {
  return {
    site: {
      findUnique: vi.fn().mockResolvedValue({
        userId: owner,
        plan,
        members,
        projectName: 'notes',
        customDomain: null,
        subdomain: 'notes-ada',
        user: { username: 'ada' },
      }),
    },
    blob: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { path: 'notes/draft.md', sha: 'sha-a', appPath: '/notes/draft' },
        ]),
    },
    annotation: {
      findMany: vi.fn().mockResolvedValue([ROW]),
      findUnique: vi.fn().mockResolvedValue({
        id: 'ann-1',
        siteId: 'site-1',
        site: { userId: owner, plan, members },
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      delete: vi.fn().mockResolvedValue(ROW),
      deleteMany: vi.fn().mockResolvedValue({ count: 4 }),
    },
  };
}

const caller = (db: unknown) =>
  appRouter.createCaller({
    session: { user: { id: 'user-1' }, expires: '' } as any,
    db: db as any,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });

beforeEach(() => vi.clearAllMocks());

describe('annotation router', () => {
  it('lets an editor of a Premium site list annotations', async () => {
    const db = makeDb('owner-1', {
      plan: 'PREMIUM',
      members: [{ userId: 'user-1', role: 'ADMIN' }],
    });
    await expect(
      caller(db).annotation.listForSite({ siteId: 'site-1' }),
    ).resolves.toBeDefined();
    expect(db.site.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          plan: true,
          members: {
            where: { userId: 'user-1' },
            select: { userId: true, role: true },
          },
        }),
      }),
    );
  });

  it('denies an editor once the site is no longer Premium', async () => {
    const db = makeDb('owner-1', {
      plan: 'FREE',
      members: [{ userId: 'user-1', role: 'ADMIN' }],
    });
    await expect(
      caller(db).annotation.listForSite({ siteId: 'site-1' }),
    ).rejects.toThrow('Site not found');
  });

  it("lists a site owner's annotations as DTOs, open first", async () => {
    const db = makeDb();
    const result = await caller(db).annotation.listForSite({
      siteId: 'site-1',
    });
    expect(result[0]).toMatchObject({
      id: 'ann-1',
      status: 'open',
      pageEdited: false,
      createdAt: '2026-10-03T10:00:00.000Z',
    });
    expect(result[0]?.pageUrl).toMatch(/\/notes\/draft$/);
    expect(db.annotation.findMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1' },
      include: { replies: { orderBy: { createdAt: 'asc' } } },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
    });
  });

  it('resolves and reopens one note through the shared bulk logic', async () => {
    const db = makeDb();
    await caller(db).annotation.setStatus({ id: 'ann-1', status: 'resolved' });
    expect(db.annotation.updateMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1', id: { in: ['ann-1'] }, status: 'open' },
      data: {
        status: 'resolved',
        resolvedAt: expect.any(Date),
        resolvedBy: null,
      },
    });
    await caller(db).annotation.setStatus({ id: 'ann-1', status: 'open' });
    expect(db.annotation.updateMany).toHaveBeenLastCalledWith({
      where: { siteId: 'site-1', id: { in: ['ann-1'] }, status: 'resolved' },
      data: { status: 'open', resolvedAt: null, resolvedBy: null },
    });
  });

  it('MEMBERS: setStatus records resolvedBy as the acting account’s name, never the email', async () => {
    const db = {
      ...makeDb(),
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ name: 'Ada Lovelace', username: 'ada' }),
      },
    };
    db.annotation.findUnique.mockResolvedValue({
      id: 'ann-1',
      siteId: 'site-1',
      site: {
        userId: 'user-1',
        plan: 'PREMIUM',
        members: [],
        privacyMode: 'MEMBERS',
      },
    });
    await caller(db).annotation.setStatus({ id: 'ann-1', status: 'resolved' });
    expect(db.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { name: true, username: true },
    });
    expect(db.annotation.updateMany.mock.calls[0]![0].data.resolvedBy).toBe(
      'Ada Lovelace',
    );
    await caller(db).annotation.setStatus({ id: 'ann-1', status: 'open' });
    expect(
      db.annotation.updateMany.mock.calls[1]![0].data.resolvedBy,
    ).toBeNull();
  });

  it("refuses everything on someone else's site", async () => {
    const db = makeDb('other-user');
    await expect(
      caller(db).annotation.listForSite({ siteId: 'site-1' }),
    ).rejects.toThrow('Site not found');
    await expect(
      caller(db).annotation.setStatus({ id: 'ann-1', status: 'resolved' }),
    ).rejects.toThrow('Annotation not found');
    await expect(caller(db).annotation.delete({ id: 'ann-1' })).rejects.toThrow(
      'Annotation not found',
    );
    await expect(
      caller(db).annotation.deleteAll({ siteId: 'site-1' }),
    ).rejects.toThrow('Site not found');
    expect(db.annotation.updateMany).not.toHaveBeenCalled();
    expect(db.annotation.delete).not.toHaveBeenCalled();
    expect(db.annotation.deleteMany).not.toHaveBeenCalled();
  });

  it('editor can moderate; viewer cannot (NOT_FOUND)', async () => {
    const editorDb = makeDb('owner-1', {
      plan: 'PREMIUM',
      members: [{ userId: 'user-1', role: 'EDITOR' }],
    });
    const asEditor = caller(editorDb);
    await expect(
      asEditor.annotation.listForSite({ siteId: 'site-1' }),
    ).resolves.toHaveLength(1);
    await asEditor.annotation.setStatus({ id: 'ann-1', status: 'resolved' });
    expect(editorDb.annotation.updateMany).toHaveBeenCalled();
    await expect(asEditor.annotation.delete({ id: 'ann-1' })).resolves.toEqual({
      success: true,
    });
    await expect(
      asEditor.annotation.deleteAll({ siteId: 'site-1' }),
    ).resolves.toEqual({ count: 4 });

    for (const role of ['VIEWER', 'COMMENTER']) {
      const db = makeDb('owner-1', {
        plan: 'PREMIUM',
        members: [{ userId: 'user-1', role }],
      });
      const c = caller(db);
      await expect(
        c.annotation.listForSite({ siteId: 'site-1' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        c.annotation.setStatus({ id: 'ann-1', status: 'resolved' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(c.annotation.delete({ id: 'ann-1' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      await expect(
        c.annotation.deleteAll({ siteId: 'site-1' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(db.annotation.updateMany).not.toHaveBeenCalled();
      expect(db.annotation.delete).not.toHaveBeenCalled();
      expect(db.annotation.deleteMany).not.toHaveBeenCalled();
    }
  });

  it('deletes one, and all, for the owner', async () => {
    const db = makeDb();
    expect(await caller(db).annotation.delete({ id: 'ann-1' })).toEqual({
      success: true,
    });
    expect(await caller(db).annotation.deleteAll({ siteId: 'site-1' })).toEqual(
      {
        count: 4,
      },
    );
    expect(db.annotation.deleteMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1' },
    });
  });
});
