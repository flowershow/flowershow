import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: { STRIPE_SECRET_KEY: 'sk_test_x', NEXT_PUBLIC_VERCEL_ENV: 'production' },
}));

vi.mock('@/server/db', () => {
  const db: any = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    site: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
    },
    accountSubscription: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

vi.mock('@/lib/storage-limits', () => ({
  getSiteStorageBytes: vi.fn(),
}));

vi.mock('@/lib/domains', () => ({
  removeDomainAndVariantFromVercelProject: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/otel-logger', () => ({
  log: vi.fn(),
  SeverityNumber: { INFO: 9, WARN: 13, ERROR: 17 },
}));

import { removeDomainAndVariantFromVercelProject } from '@/lib/domains';
import { log } from '@/lib/otel-logger';
import { getSiteStorageBytes } from '@/lib/storage-limits';
import prisma from '@/server/db';
import {
  type AccountPlanInput,
  computeSitePlans,
  downgradeSiteToFree,
  getCoveringAccountPlan,
  reconcileAfterSiteChange,
  reconcileOnDashboardVisit,
  reconcileUserSitePlans,
  type SitePlanInput,
  type SitePlanTarget,
} from './site-plans';

// A FREE site.
function site(
  id: string,
  overrides: Partial<SitePlanInput> = {},
): SitePlanInput {
  return {
    id,
    plan: 'FREE',
    planSource: null,
    siteSubscriptionStatus: null,
    ...overrides,
  };
}

const live: AccountPlanInput = { status: 'active' };

const premiumAccount = (id: string): SitePlanTarget => ({
  id,
  plan: 'PREMIUM',
  planSource: 'ACCOUNT',
});
const free = (id: string): SitePlanTarget => ({
  id,
  plan: 'FREE',
  planSource: null,
});

describe('computeSitePlans', () => {
  it('never downgrades MANUAL', () => {
    const [t] = computeSitePlans(
      [site('m', { plan: 'PREMIUM', planSource: 'MANUAL' })],
      null,
    );
    expect(t).toEqual({ id: 'm', plan: 'PREMIUM', planSource: 'MANUAL' });
  });

  it('treats PREMIUM with null source as MANUAL', () => {
    const [t] = computeSitePlans(
      [site('p', { plan: 'PREMIUM', planSource: null })],
      { status: 'canceled' },
    );
    expect(t).toEqual({ id: 'p', plan: 'PREMIUM', planSource: null });
  });

  describe('FREE site left with a MANUAL source', () => {
    const stuck = site('m', { planSource: 'MANUAL' });

    it('is plain FREE with no account plan', () => {
      expect(computeSitePlans([stuck], null)).toEqual([free('m')]);
    });

    it('is covered by an account plan', () => {
      expect(computeSitePlans([stuck], live)).toEqual([premiumAccount('m')]);
    });
  });

  it('site subscription wins over account', () => {
    const [t] = computeSitePlans(
      [
        site('s', {
          plan: 'PREMIUM',
          planSource: 'SITE',
          siteSubscriptionStatus: 'active',
        }),
      ],
      live,
    );
    expect(t).toEqual({ id: 's', plan: 'PREMIUM', planSource: 'SITE' });
  });

  it('an account plan covers every non-manual site, however many', () => {
    const sites = Array.from({ length: 12 }, (_, i) => site(`s${i}`));
    expect(computeSitePlans(sites, live)).toEqual(
      sites.map((s) => premiumAccount(s.id)),
    );
  });

  it.each(['active', 'trialing', 'past_due'] as const)(
    'a %s account covers',
    (status) => {
      expect(computeSitePlans([site('a')], { status })).toEqual([
        premiumAccount('a'),
      ]);
    },
  );

  it('incomplete account covers nothing', () => {
    const sites = [
      site('a', { plan: 'PREMIUM', planSource: 'ACCOUNT' }),
      site('b'),
    ];
    expect(computeSitePlans(sites, { status: 'incomplete' })).toEqual([
      free('a'),
      free('b'),
    ]);
  });

  it('lapsed account downgrades ACCOUNT sites only', () => {
    const sites = [
      site('acc', { plan: 'PREMIUM', planSource: 'ACCOUNT' }),
      site('sub', {
        plan: 'PREMIUM',
        planSource: 'SITE',
        siteSubscriptionStatus: 'active',
      }),
      site('man', { plan: 'PREMIUM', planSource: 'MANUAL' }),
    ];
    expect(computeSitePlans(sites, { status: 'canceled' })).toEqual([
      free('acc'),
      { id: 'sub', plan: 'PREMIUM', planSource: 'SITE' },
      { id: 'man', plan: 'PREMIUM', planSource: 'MANUAL' },
    ]);
  });

  it('canceled site subscription under an account plan becomes ACCOUNT', () => {
    const [t] = computeSitePlans(
      [
        site('s', {
          plan: 'PREMIUM',
          planSource: 'SITE',
          siteSubscriptionStatus: 'canceled',
        }),
      ],
      live,
    );
    expect(t).toEqual(premiumAccount('s'));
  });
});

// A site row as reconcileUserSitePlans selects it.
function dbSite(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    plan: 'FREE',
    planSource: null,
    customDomain: null,
    storageAllowanceBytes: null,
    subscription: null,
    ...overrides,
  };
}

describe('reconcileUserSitePlans', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.site.update).mockResolvedValue({} as any);
    vi.mocked(getSiteStorageBytes).mockResolvedValue(0);
  });

  it('downgrades lapsed SITE and ACCOUNT sites and never touches MANUAL', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('man', { plan: 'PREMIUM', planSource: 'MANUAL' }),
      dbSite('sub', {
        plan: 'PREMIUM',
        planSource: 'SITE',
        subscription: { status: 'canceled' },
      }),
      dbSite('acc', {
        plan: 'PREMIUM',
        planSource: 'ACCOUNT',
      }),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'canceled',
    } as any);

    const { changed } = await reconcileUserSitePlans('user-1');

    expect(prisma.site.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub', plan: 'PREMIUM', planSource: 'SITE' },
      data: expect.objectContaining({ plan: 'FREE', planSource: null }),
    });
    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'acc', plan: 'PREMIUM', planSource: 'ACCOUNT' },
      data: expect.objectContaining({ plan: 'FREE', planSource: null }),
    });
    const touched = [
      ...vi.mocked(prisma.site.updateMany).mock.calls,
      ...vi.mocked(prisma.site.update).mock.calls,
    ].map((c) => (c[0] as any).where.id);
    expect(touched).not.toContain('man');
    expect(changed.map((t) => t.id).sort()).toEqual(['acc', 'sub']);
  });

  it('reads and writes under the user row lock, removing domains after commit', async () => {
    const order: string[] = [];
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: any) => {
      order.push('begin');
      const result = await fn(prisma);
      order.push('commit');
      return result;
    }) as any);
    vi.mocked(prisma.$queryRaw).mockImplementation((async () => {
      order.push('lock');
      return [];
    }) as any);
    vi.mocked(prisma.site.findMany).mockImplementation((async () => {
      order.push('read');
      return [
        dbSite('acc', {
          plan: 'PREMIUM',
          planSource: 'ACCOUNT',
          customDomain: 'notes.example.com',
        }),
      ];
    }) as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'canceled',
    } as any);
    vi.mocked(prisma.site.updateMany).mockImplementation((async () => {
      order.push('write');
      return { count: 1 };
    }) as any);
    vi.mocked(removeDomainAndVariantFromVercelProject).mockImplementation(
      (async () => {
        order.push('vercel');
      }) as any,
    );

    await reconcileUserSitePlans('user-1');

    expect(order).toEqual([
      'begin',
      'lock',
      'read',
      'write',
      'commit',
      'vercel',
    ]);
    expect(
      (
        vi.mocked(prisma.$queryRaw).mock.calls[0]![0] as unknown as string[]
      ).join(''),
    ).toMatch(/"User" WHERE id = .* FOR UPDATE/);
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: any) =>
      fn(prisma)) as any);
  });

  it("only loads the user's non-temporary sites", async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([]);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);

    await reconcileUserSitePlans('user-1');

    expect(prisma.site.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1', isTemporary: false },
      }),
    );
  });

  it('reconcile loses the race safely', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('sub', {
        plan: 'PREMIUM',
        planSource: 'SITE',
        customDomain: 'example.com',
        subscription: { status: 'canceled' },
      }),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    // An admin set MANUAL between our read and our write.
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 0 } as any);

    const { changed } = await reconcileUserSitePlans('user-1');

    expect(prisma.site.updateMany).toHaveBeenCalledTimes(1);
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
    expect(prisma.site.update).not.toHaveBeenCalled();
    expect(changed).toEqual([]);
  });

  it('writes nothing when every site already matches', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('free'),
      dbSite('sub', {
        plan: 'PREMIUM',
        planSource: 'SITE',
        subscription: { status: 'active' },
      }),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);

    const { changed } = await reconcileUserSitePlans('user-1');

    expect(prisma.site.updateMany).not.toHaveBeenCalled();
    expect(changed).toEqual([]);
  });

  it('covers every site under an Ultra plan', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('a'),
      dbSite('b'),
      dbSite('c', { plan: 'PREMIUM', planSource: 'MANUAL' }),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'active',
    } as any);

    const { changed } = await reconcileUserSitePlans('user-1');

    expect(prisma.site.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'a', plan: 'FREE', planSource: null },
      data: { plan: 'PREMIUM', planSource: 'ACCOUNT' },
    });
    expect(changed).toEqual([premiumAccount('a'), premiumAccount('b')]);
  });

  it('a granted plan covers every non-manual site without a subscription', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('a'),
      dbSite('c', { plan: 'PREMIUM', planSource: 'MANUAL' }),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: 'UNLIMITED',
    } as any);

    const { changed } = await reconcileUserSitePlans('user-1');

    expect(changed).toEqual([premiumAccount('a')]);
  });

  it('a granted plan wins over a lapsed subscription', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('acc', { plan: 'PREMIUM', planSource: 'ACCOUNT' }),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'canceled',
    } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: 'UNLIMITED',
    } as any);

    const { changed } = await reconcileUserSitePlans('user-1');

    expect(changed).toEqual([]);
    expect(prisma.site.updateMany).not.toHaveBeenCalled();
  });
});

describe('downgradeSiteToFree', () => {
  const expected = { plan: 'PREMIUM', planSource: 'SITE' } as const;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(getSiteStorageBytes).mockResolvedValue(0);
  });

  it('removes the custom domain and keeps password protection', async () => {
    const changed = await downgradeSiteToFree(
      {
        id: 'site-1',
        customDomain: 'example.com',
        storageAllowanceBytes: null,
      },
      expected,
    );

    expect(changed).toBe(true);
    expect(prisma.site.updateMany).toHaveBeenCalledTimes(1);
    const args = vi.mocked(prisma.site.updateMany).mock.lastCall![0] as any;
    expect(args.where).toEqual({
      id: 'site-1',
      plan: 'PREMIUM',
      planSource: 'SITE',
    });
    expect(args.data).toMatchObject({
      plan: 'FREE',
      planSource: null,
      customDomain: null,
    });
    expect(args.data).not.toHaveProperty('privacyMode');
    expect(args.data).not.toHaveProperty('accessPasswordHash');
    expect(args.data).not.toHaveProperty('tokenVersion');
    expect(args.data).not.toHaveProperty('storageAllowanceBytes');
    expect(removeDomainAndVariantFromVercelProject).toHaveBeenCalledWith(
      'example.com',
    );
    // The domain leaves Vercel only after the DB write.
    expect(
      vi.mocked(prisma.site.updateMany).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(removeDomainAndVariantFromVercelProject).mock
        .invocationCallOrder[0]!,
    );
  });

  it('sets a storage allowance of ceil(total * 1.1) when over the Free cap', async () => {
    const total = 300 * 1024 * 1024 + 1;
    vi.mocked(getSiteStorageBytes).mockResolvedValue(total);

    await downgradeSiteToFree(
      { id: 'site-1', customDomain: null, storageAllowanceBytes: null },
      expected,
    );

    const data = (vi.mocked(prisma.site.updateMany).mock.lastCall![0] as any)
      .data;
    expect(data.storageAllowanceBytes).toBe(
      BigInt(Math.ceil((total * 11) / 10)),
    );
    expect(data).not.toHaveProperty('customDomain');
  });

  it('race lost: no Vercel call', async () => {
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 0 } as any);

    const changed = await downgradeSiteToFree(
      {
        id: 'site-1',
        customDomain: 'example.com',
        storageAllowanceBytes: null,
      },
      expected,
    );

    expect(changed).toBe(false);
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
  });

  it('Vercel failure is logged at ERROR, not rethrown; the DB write stands', async () => {
    vi.mocked(removeDomainAndVariantFromVercelProject).mockRejectedValueOnce(
      new Error('vercel down'),
    );

    await expect(
      downgradeSiteToFree(
        {
          id: 'site-1',
          customDomain: 'example.com',
          storageAllowanceBytes: null,
        },
        expected,
      ),
    ).resolves.toBe(true);

    expect(prisma.site.updateMany).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      17,
      expect.objectContaining({ siteId: 'site-1', domain: 'example.com' }),
    );
  });
});

describe('reconcileAfterSiteChange', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
  });

  it('puts a new site on the account plan', async () => {
    const covered = ['a', 'b', 'c', 'd'].map((id) =>
      dbSite(id, {
        plan: 'PREMIUM',
        planSource: 'ACCOUNT',
      }),
    );
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      ...covered,
      dbSite('new'),
    ] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'active',
    } as any);

    await reconcileAfterSiteChange('user-1', 'new');

    expect(prisma.site.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'new', plan: 'FREE', planSource: null },
      data: {
        plan: 'PREMIUM',
        planSource: 'ACCOUNT',
      },
    });
  });

  it('does not reconcile without an account subscription', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);

    await reconcileAfterSiteChange('user-1', 'new');

    expect(prisma.site.findMany).not.toHaveBeenCalled();
    expect(prisma.site.updateMany).not.toHaveBeenCalled();
  });

  it('puts a new site on a granted plan without a subscription', async () => {
    vi.mocked(prisma.site.findMany).mockResolvedValue([dbSite('new')] as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: 'UNLIMITED',
    } as any);

    await reconcileAfterSiteChange('user-1', 'new');

    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'new', plan: 'FREE', planSource: null },
      data: { plan: 'PREMIUM', planSource: 'ACCOUNT' },
    });
  });

  it('logs and swallows reconciler errors', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'active',
    } as any);
    vi.mocked(prisma.site.findMany).mockRejectedValue(new Error('db down'));

    await expect(
      reconcileAfterSiteChange('user-1', 'new'),
    ).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      17,
      expect.objectContaining({ userId: 'user-1', siteId: 'new' }),
    );
  });
});

describe('reconcileOnDashboardVisit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(getSiteStorageBytes).mockResolvedValue(0);
  });

  it('does nothing without a grant or account-covered sites', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: null,
    } as any);
    vi.mocked(prisma.site.count).mockResolvedValue(0);

    await reconcileOnDashboardVisit('user-1');

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.site.findMany).not.toHaveBeenCalled();
  });

  it('applies a grant set in the DB', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: 'UNLIMITED',
    } as any);
    vi.mocked(prisma.site.count).mockResolvedValue(0);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.site.findMany).mockResolvedValue([dbSite('a')] as any);

    await reconcileOnDashboardVisit('user-1');

    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'a', plan: 'FREE', planSource: null },
      data: { plan: 'PREMIUM', planSource: 'ACCOUNT' },
    });
  });

  it('leaves a covering paid plan to its webhooks', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: null,
    } as any);
    vi.mocked(prisma.site.count).mockResolvedValue(3);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'active',
    } as any);

    await reconcileOnDashboardVisit('user-1');

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('downgrades account-covered sites once the grant is removed', async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: null,
    } as any);
    vi.mocked(prisma.site.count).mockResolvedValue(1);
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      dbSite('acc', { plan: 'PREMIUM', planSource: 'ACCOUNT' }),
    ] as any);

    await reconcileOnDashboardVisit('user-1');

    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'acc', plan: 'PREMIUM', planSource: 'ACCOUNT' },
      data: expect.objectContaining({ plan: 'FREE', planSource: null }),
    });
  });

  it('logs and swallows errors', async () => {
    vi.mocked(prisma.user.findUnique).mockRejectedValue(new Error('db down'));

    await expect(reconcileOnDashboardVisit('user-1')).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      17,
      expect.objectContaining({ userId: 'user-1' }),
    );
  });
});

describe('getCoveringAccountPlan', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is a covering paid plan before a grant', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      plan: 'ULTRA',
      status: 'active',
    } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: 'UNLIMITED',
    } as any);
    expect(await getCoveringAccountPlan('user-1')).toBe('ULTRA');
  });

  it('is the grant when the paid plan has lapsed', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      plan: 'ULTRA',
      status: 'canceled',
    } as any);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: 'UNLIMITED',
    } as any);
    expect(await getCoveringAccountPlan('user-1')).toBe('UNLIMITED');
  });

  it('is null with neither', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      accountPlanGrant: null,
    } as any);
    expect(await getCoveringAccountPlan('user-1')).toBeNull();
  });
});
