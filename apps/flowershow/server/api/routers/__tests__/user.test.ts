import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks (must come before imports that depend on them) ──────────

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));

vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/pr-previews/end-previews', () => ({
  endPreviews: vi.fn().mockResolvedValue(['preview-1']),
}));
const { heldBy } = vi.hoisted(() => ({ heldBy: vi.fn() }));
vi.mock('@/server/db', () => ({
  db: {},
  default: {
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({ $executeRaw: vi.fn(), site: { findFirst: heldBy } }),
  },
}));
vi.mock('@/lib/stripe', () => ({ stripe: {} }));
vi.mock('@/lib/typesense', () => ({ deleteSiteCollection: vi.fn() }));
vi.mock('@/lib/content-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/content-store')>()),
  deleteProject: vi.fn(),
}));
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
  removeDomainAndVariantFromVercelProject: vi.fn().mockResolvedValue([]),
  getDomainVariant: (d: string) =>
    d.startsWith('www.') ? d.slice(4) : `www.${d}`,
  validDomainRegex: /./,
}));
vi.mock('@/lib/github', () => ({
  fetchGitHubScopes: vi.fn(),
  fetchGitHubScopeRepositories: vi.fn(),
}));

// Email delivery is exercised end-to-end in the webhook idempotency tests; here
// we assert the mutation delegates to the transactional-email seam correctly.
vi.mock('@/lib/transactional-email', () => ({
  sendTransactionalEmail: vi.fn().mockResolvedValue({ sent: true }),
}));

// ── Imports ───────────────────────────────────────────────────────

import { appRouter } from '@/server/api/root';
import { env } from '@/env.mjs';
import { deleteProject } from '@/lib/content-store';
import { endPreviews } from '@/lib/pr-previews/end-previews';
import { removeDomainAndVariantFromVercelProject } from '@/lib/domains';
import PostHogClient from '@/lib/server-posthog';
import { sendTransactionalEmail } from '@/lib/transactional-email';
import { deleteSiteCollection } from '@/lib/typesense';

// ── Helpers ───────────────────────────────────────────────────────

function makeDb(user: { sites: unknown[]; [key: string]: unknown }) {
  return {
    site: { findMany: vi.fn().mockResolvedValue(user.sites) },
    user: {
      findUnique: vi.fn().mockResolvedValue(user),
      delete: vi.fn().mockResolvedValue({}),
    },
  };
}

function createCaller(db: unknown) {
  return appRouter.createCaller({
    session: { user: { id: 'user-1' }, expires: '' } as any,
    db: db as any,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

const USER = {
  username: 'ada',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  sites: [] as unknown[],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('user.deleteAccount', () => {
  it('sends the account-deletion confirmation to the right address after deleting', async () => {
    const db = makeDb(USER);
    const caller = createCaller(db);

    const result = await caller.user.deleteAccount({ confirm: 'ada' });

    expect(result).toEqual({ success: true });
    expect(db.user.delete).toHaveBeenCalledWith({ where: { id: 'user-1' } });
    // Previews stop building before the clean-up.
    expect(endPreviews).toHaveBeenCalledWith({ userId: 'user-1' });
    expect(sendTransactionalEmail).toHaveBeenCalledTimes(1);
    expect(sendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        type: 'account_deleted',
        idempotencyKey: 'account-deleted:user-1',
      }),
    );
  });

  describe('with sites', () => {
    const makeSitesDb = () =>
      makeDb({
        ...USER,
        sites: [
          { id: 's1', projectName: 'one', customDomain: null },
          { id: 's2', projectName: 'two', customDomain: 'two.example.com' },
        ],
      });

    it('deletes the files and search index of every site, before the account', async () => {
      const db = makeSitesDb();
      db.user.delete.mockImplementation(async () => {
        for (const id of ['s1', 's2']) {
          expect(deleteProject).toHaveBeenCalledWith(id);
          expect(deleteSiteCollection).toHaveBeenCalledWith(id);
        }
        vi.mocked(deleteProject).mockClear();
      });
      await createCaller(db).user.deleteAccount({ confirm: 'ada' });

      expect(db.user.delete).toHaveBeenCalledTimes(1);
      // Once more after the account is gone.
      expect(vi.mocked(deleteProject).mock.calls).toEqual([['s1'], ['s2']]);
    });

    it.each([
      ['files', deleteProject],
      ['search index', deleteSiteCollection],
    ])(
      'keeps the account when deleting the %s of a site fails',
      async (_, fn) => {
        vi.mocked(fn)
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(new Error('internal detail'));
        const db = makeSitesDb();

        await expect(
          createCaller(db).user.deleteAccount({ confirm: 'ada' }),
        ).rejects.toThrow(/still here. Please try again/);

        expect(db.user.delete).not.toHaveBeenCalled();
        expect(sendTransactionalEmail).not.toHaveBeenCalled();
        expect(PostHogClient().captureException).toHaveBeenCalledWith(
          expect.any(Error),
          'system',
          expect.objectContaining({ operation: 'delete_account' }),
        );
      },
    );

    it('also cleans up a site added while the account was being deleted', async () => {
      const db = makeSitesDb();
      db.site.findMany.mockResolvedValue([{ id: 's3', customDomain: null }]);
      await createCaller(db).user.deleteAccount({ confirm: 'ada' });

      expect(deleteProject).toHaveBeenLastCalledWith('s3');
      expect(deleteSiteCollection).toHaveBeenLastCalledWith('s3');
    });

    it('keeps quiet about the cause when deleting the account row fails', async () => {
      const db = makeSitesDb();
      db.user.delete.mockRejectedValue(new Error('internal detail'));
      // The delete is tried several times, with pauses
      vi.useFakeTimers();
      try {
        const refused = expect(
          createCaller(db).user.deleteAccount({ confirm: 'ada' }),
        ).rejects.toThrow(/still here. Please try again/);
        await vi.runAllTimersAsync();
        await refused;
      } finally {
        vi.useRealTimers();
      }
      expect(db.user.delete.mock.calls.length).toBeGreaterThan(1);
      expect(sendTransactionalEmail).not.toHaveBeenCalled();
    });

    it('reports a failure after the account is gone, and still finishes', async () => {
      const db = makeSitesDb();
      db.user.delete.mockImplementation(async () => {
        vi.mocked(deleteProject).mockRejectedValueOnce(new Error('storage'));
      });
      const result = await createCaller(db).user.deleteAccount({
        confirm: 'ada',
      });

      expect(result).toEqual({ success: true });
      expect(PostHogClient().captureException).toHaveBeenCalledWith(
        expect.any(Error),
        'system',
        expect.objectContaining({ siteId: 's1' }),
      );
      expect(deleteProject).toHaveBeenLastCalledWith('s2');
      expect(sendTransactionalEmail).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['removes custom domains in production', null, [['two.example.com']]],
      ['keeps a domain another site holds by now', { id: 'other' }, []],
    ])('%s', async (_name, holder, removed) => {
      heldBy.mockResolvedValue(holder);
      vi.mocked(removeDomainAndVariantFromVercelProject).mockClear();
      const before = env.NEXT_PUBLIC_VERCEL_ENV;
      (env as any).NEXT_PUBLIC_VERCEL_ENV = 'production';
      try {
        await createCaller(makeSitesDb()).user.deleteAccount({
          confirm: 'ada',
        });
      } finally {
        (env as any).NEXT_PUBLIC_VERCEL_ENV = before;
      }
      expect(
        vi.mocked(removeDomainAndVariantFromVercelProject).mock.calls,
      ).toEqual(removed);
    });
  });

  it('does not delete or email when the confirmation does not match the username', async () => {
    const db = makeDb(USER);
    const caller = createCaller(db);

    await expect(
      caller.user.deleteAccount({ confirm: 'wrong' }),
    ).rejects.toThrow('Confirmation does not match username');

    expect(db.user.delete).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('blocks deletion when a live account plan exists', async () => {
    const db = makeDb({ ...USER, accountSubscription: { status: 'active' } });
    const caller = createCaller(db);

    await expect(caller.user.deleteAccount({ confirm: 'ada' })).rejects.toThrow(
      'Please cancel your account plan before deleting your account.',
    );

    expect(db.user.delete).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('allows deletion when the account plan is canceled', async () => {
    const db = makeDb({ ...USER, accountSubscription: { status: 'canceled' } });
    const caller = createCaller(db);

    await caller.user.deleteAccount({ confirm: 'ada' });

    expect(db.user.delete).toHaveBeenCalled();
  });

  it('blocks deletion (and sends nothing) when a site has an active subscription', async () => {
    const db = makeDb({
      ...USER,
      sites: [
        {
          id: 's1',
          projectName: 'my-site',
          subscription: { status: 'active' },
        },
      ],
    });
    const caller = createCaller(db);

    await expect(caller.user.deleteAccount({ confirm: 'ada' })).rejects.toThrow(
      /active subscription/,
    );

    expect(db.user.delete).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });
});

describe('user.getSites', () => {
  const row = (
    id: string,
    userId: string,
    plan: string,
    username: string,
    members: { userId: string; role: string }[] = [],
  ) => ({
    id,
    projectName: id,
    subdomain: id,
    customDomain: null,
    plan,
    planSource: null,
    userId,
    user: { username },
    members,
  });

  it('getSites returns access roles for owned and shared sites', async () => {
    const db = {
      site: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            row('b-shared', 'owner-2', 'PREMIUM', 'bob', [
              { userId: 'user-1', role: 'EDITOR' },
            ]),
            row('a-admin', 'owner-4', 'PREMIUM', 'dan', [
              { userId: 'user-1', role: 'ADMIN' },
            ]),
            row('mine', 'user-1', 'FREE', 'ada'),
            row('c-lapsed', 'owner-3', 'FREE', 'cat', [
              { userId: 'user-1', role: 'EDITOR' },
            ]),
          ]),
      },
    };
    const sites = await createCaller(db).user.getSites({});
    const arg = db.site.findMany.mock.calls[0]![0];
    expect(arg.where.OR[0]).toEqual({ userId: 'user-1' });
    expect(arg.select.members).toEqual({
      where: { userId: 'user-1' },
      select: { userId: true, role: true },
    });
    expect(sites.map((s) => [s.id, s.role, s.lapsed, s.ownerUsername])).toEqual(
      [
        ['mine', 'owner', false, 'ada'],
        ['a-admin', 'admin', false, 'dan'],
        ['b-shared', 'editor', false, 'bob'],
        ['c-lapsed', 'editor', true, 'cat'],
      ],
    );
    expect(sites[0]).not.toHaveProperty('accessPasswordHash');
    expect(sites[0]).not.toHaveProperty('members');
  });

  it('getSites lists viewer and commenter rows too', async () => {
    const db = {
      site: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            row('v-site', 'owner-2', 'PREMIUM', 'bob', [
              { userId: 'user-1', role: 'VIEWER' },
            ]),
            row('c-site', 'owner-3', 'PREMIUM', 'cat', [
              { userId: 'user-1', role: 'COMMENTER' },
            ]),
          ]),
      },
    };
    const sites = await createCaller(db).user.getSites({});
    const arg = db.site.findMany.mock.calls[0]![0];
    // Every membership, whatever its role (REST and MCP keep the publish filter).
    expect(arg.where.OR[1]).toEqual({
      members: { some: { userId: 'user-1' } },
    });
    expect(sites.map((s) => [s.id, s.role, s.lapsed])).toEqual([
      ['c-site', 'commenter', false],
      ['v-site', 'viewer', false],
    ]);
  });

  it('a lapsed admin row is role admin with lapsed true', async () => {
    const db = {
      site: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            row('x', 'owner-2', 'FREE', 'bob', [
              { userId: 'user-1', role: 'ADMIN' },
            ]),
          ]),
      },
    };
    const [site] = await createCaller(db).user.getSites({});
    expect(site).toMatchObject({ role: 'admin', lapsed: true });
  });
});
