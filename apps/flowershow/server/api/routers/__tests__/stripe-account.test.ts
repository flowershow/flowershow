import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks (must come before imports that depend on them) ──────────

// The router reads the bundle coupon ids at module load.
await vi.hoisted(async () => {
  const { env } = await import('@/env.mjs');
  (env as any).STRIPE_BUNDLE_COUPON_A = 'coupon_a';
  (env as any).STRIPE_BUNDLE_COUPON_B = 'coupon_b';
});

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));

vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/server/db', () => ({ db: {}, default: {} }));

vi.mock('@/lib/stripe', () => ({
  FLOWERSHOW_PLATFORM: 'flowershow',
  stripe: {
    checkout: { sessions: { create: vi.fn(), list: vi.fn(() => []) } },
    prices: { retrieve: vi.fn() },
    coupons: { retrieve: vi.fn() },
    customers: { retrieve: vi.fn() },
    billingPortal: { sessions: { create: vi.fn() } },
  },
}));

const { capture, shutdown } = vi.hoisted(() => ({
  capture: vi.fn(),
  shutdown: vi.fn(),
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({ capture, shutdown }),
}));

vi.mock('@/lib/account-billing', () => ({
  getOrCreateStripeCustomer: vi.fn().mockResolvedValue('cus_1'),
}));

vi.mock('@/lib/otel-logger', () => ({
  log: vi.fn(),
  SeverityNumber: { ERROR: 17, WARN: 13, INFO: 9 },
}));

// Keep the real price tables; the flag and the Premium price choice are
// mocked (both depend on the launch switch).
vi.mock('@/lib/account-plans', async (orig) => {
  const actual = await orig<typeof import('@/lib/account-plans')>();
  return {
    ...actual,
    accountPlansEnabled: vi.fn().mockReturnValue(false),
    premiumPriceId: vi.fn(actual.premiumPriceId),
  };
});

// ── Imports ───────────────────────────────────────────────────────

import { getOrCreateStripeCustomer } from '@/lib/account-billing';
import {
  ACCOUNT_PLAN_VISIT_ALLOWANCE,
  ACCOUNT_PORTAL_CONFIG_IDS,
  ACCOUNT_PRICE_IDS,
  accountPlansEnabled,
  PREMIUM_PRICE_IDS,
  premiumPriceId,
} from '@/lib/account-plans';
import { log, SeverityNumber } from '@/lib/otel-logger';
import { stripe } from '@/lib/stripe';
import { appRouter } from '@/server/api/root';

// ── Helpers ───────────────────────────────────────────────────────

const mockCreateSession = vi.mocked(stripe.checkout.sessions.create);

function makeDb(
  opts: {
    accountSubscription?: unknown;
    site?: unknown;
    siteSubscription?: unknown;
    accountPlanGrant?: string;
  } = {},
) {
  return {
    $transaction: vi.fn((fn: any) =>
      fn({ $queryRaw: async () => [{ locked: true }] }),
    ),
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'user-1',
        email: 'ada@example.com',
        stripeCustomerId: null,
        accountPlanGrant: opts.accountPlanGrant ?? null,
      }),
    },
    accountSubscription: {
      findUnique: vi.fn().mockResolvedValue(opts.accountSubscription ?? null),
    },
    site: {
      count: vi.fn().mockResolvedValue(2),
      findUnique: vi.fn().mockResolvedValue(
        opts.site ?? {
          id: 'site-1',
          userId: 'user-1',
          planSource: null,
          user: { email: 'ada@example.com' },
        },
      ),
    },
    subscription: {
      findUnique: vi.fn().mockResolvedValue(opts.siteSubscription ?? null),
      count: vi.fn().mockResolvedValue(0),
    },
  };
}

function createCaller(db: any, userId = 'user-1') {
  return appRouter.createCaller({
    session: { user: { id: userId }, expires: '' } as any,
    db: db as any,
  } as any);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(accountPlansEnabled).mockReturnValue(false);
  vi.mocked(getOrCreateStripeCustomer).mockResolvedValue('cus_1');
  mockCreateSession.mockResolvedValue({
    url: 'https://checkout.test/x',
  } as any);
  // Placeholder ids, reset before each test.
  ACCOUNT_PRICE_IDS.test.ULTRA.month = 'price_ultra_month_test';
  ACCOUNT_PRICE_IDS.test.ULTRA.year = 'price_ultra_year_test';
  ACCOUNT_PRICE_IDS.test.UNLIMITED.month = 'price_unl_month_test';
  ACCOUNT_PRICE_IDS.test.UNLIMITED.year = 'price_unl_year_test';
});

// ── Tests ─────────────────────────────────────────────────────────

describe('stripe.createAccountCheckoutSession', () => {
  it('is PRECONDITION_FAILED and never calls Stripe when the flag is off', async () => {
    const caller = createCaller(makeDb());
    await expect(
      caller.stripe.createAccountCheckoutSession({
        plan: 'ULTRA',
        interval: 'year',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(mockCreateSession).not.toHaveBeenCalled();
    expect(getOrCreateStripeCustomer).not.toHaveBeenCalled();
  });

  it('creates one subscription checkout with account metadata and no discounts', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    const caller = createCaller(makeDb());

    const result = await caller.stripe.createAccountCheckoutSession({
      plan: 'ULTRA',
      interval: 'year',
      source: 'account_billing',
    });

    expect(result).toEqual({ url: 'https://checkout.test/x' });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
    const args = mockCreateSession.mock.calls[0]![0] as any;
    const metadata = {
      platform: 'flowershow',
      kind: 'account',
      userId: 'user-1',
    };
    expect(args.mode).toBe('subscription');
    expect(args.customer).toBe('cus_1');
    expect(args.client_reference_id).toBe('user-1');
    expect(args.line_items).toEqual([
      { price: 'price_ultra_year_test', quantity: 1 },
    ]);
    expect(args.metadata).toEqual({
      ...metadata,
      source: 'account_billing',
      offer: 'price_ultra_year_test:',
    });
    expect(capture).toHaveBeenCalledWith({
      distinctId: 'user-1',
      event: 'checkout_started',
      properties: {
        source: 'account_billing',
        plan: 'ULTRA',
        interval: 'year',
        site_count: 2,
      },
    });
    expect(args.subscription_data.metadata).toEqual(metadata);
    expect(args).not.toHaveProperty('discounts');
    expect(args.success_url).toMatch(
      /\/settings\/billing\?upgrade_success=true$/,
    );
    expect(args.cancel_url).toMatch(
      /\/settings\/billing\?upgrade_cancelled=true$/,
    );
  });

  it('is PRECONDITION_FAILED when the plan has no price id', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    ACCOUNT_PRICE_IDS.test.ULTRA.year = null;
    const caller = createCaller(makeDb());
    await expect(
      caller.stripe.createAccountCheckoutSession({
        plan: 'ULTRA',
        interval: 'year',
      }),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('is BAD_REQUEST when the user already has a live account plan', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    const caller = createCaller(
      makeDb({ accountSubscription: { status: 'incomplete' } }),
    );
    await expect(
      caller.stripe.createAccountCheckoutSession({
        plan: 'ULTRA',
        interval: 'month',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'You already have an account plan. Change it from Billing.',
    });
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('is BAD_REQUEST when the account has a granted plan', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    const caller = createCaller(makeDb({ accountPlanGrant: 'UNLIMITED' }));
    await expect(
      caller.stripe.createAccountCheckoutSession({
        plan: 'ULTRA',
        interval: 'month',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('allows a new checkout when the previous account plan was canceled', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    const caller = createCaller(
      makeDb({ accountSubscription: { status: 'canceled' } }),
    );
    await caller.stripe.createAccountCheckoutSession({
      plan: 'UNLIMITED',
      interval: 'month',
    });
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
  });
});

describe('stripe.createCheckoutSession (per site)', () => {
  it('records the checkout, and still gives the link when PostHog fails', async () => {
    shutdown.mockRejectedValueOnce(new Error('PostHog is down'));
    // Nobody waits longer than this to reach Stripe.
    const maxWait = 1500;
    const result = await createCaller(makeDb()).stripe.createCheckoutSession({
      siteId: 'site-1',
      priceId: 'price_yearly',
      source: 'billing_settings',
    });
    expect(result).toEqual({ url: 'https://checkout.test/x' });
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'checkout_started',
        properties: {
          source: 'billing_settings',
          plan: 'PREMIUM',
          interval: 'year',
          site_count: 2,
        },
      }),
    );
    expect(shutdown).toHaveBeenCalledWith(maxWait);
  });

  it('does not refuse a payment over a source it does not know', async () => {
    await createCaller(makeDb()).stripe.createCheckoutSession({
      siteId: 'site-1',
      priceId: 'price_yearly',
      source: 'from_a_newer_version' as 'unknown',
    });
    const args = mockCreateSession.mock.calls[0]![0] as any;
    expect(args.metadata).toMatchObject({
      source: 'unknown',
    });
  });

  it('records nothing when there is no checkout', async () => {
    await expect(
      createCaller(
        makeDb({ siteSubscription: { status: 'active' } }),
      ).stripe.createCheckoutSession({
        siteId: 'site-1',
        priceId: 'price_yearly',
      }),
    ).rejects.toThrow();
    expect(capture).not.toHaveBeenCalled();
  });

  it('rejects an account price id', async () => {
    const caller = createCaller(makeDb());
    await expect(
      caller.stripe.createCheckoutSession({
        siteId: 'site-1',
        priceId: 'price_ultra_month_test',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mockCreateSession).not.toHaveBeenCalled();
  });

  it('accepts the current Premium price id from code', async () => {
    const caller = createCaller(makeDb());
    await caller.stripe.createCheckoutSession({
      siteId: 'site-1',
      priceId: PREMIUM_PRICE_IDS.test.year!,
    });
    const args = mockCreateSession.mock.calls[0]![0] as any;
    expect(args.line_items).toEqual([
      { price: PREMIUM_PRICE_IDS.test.year, quantity: 1 },
    ]);
  });

  it('still accepts the legacy env Premium price id', async () => {
    const caller = createCaller(makeDb());
    const result = await caller.stripe.createCheckoutSession({
      siteId: 'site-1',
      priceId: 'price_monthly',
    });
    expect(result.url).toBe('https://checkout.test/x');
    expect(mockCreateSession).toHaveBeenCalledTimes(1);
  });

  const siteWith = (plan: string, planSource: string | null) => ({
    id: 'site-1',
    userId: 'user-1',
    plan,
    planSource,
    user: { email: 'ada@example.com' },
  });

  it.each(['ACCOUNT', 'MANUAL'])(
    'is BAD_REQUEST when the site is already Premium via %s',
    async (planSource) => {
      vi.mocked(accountPlansEnabled).mockReturnValue(true);
      const caller = createCaller(
        makeDb({ site: siteWith('PREMIUM', planSource) }),
      );
      await expect(
        caller.stripe.createCheckoutSession({
          siteId: 'site-1',
          priceId: 'price_monthly',
        }),
      ).rejects.toMatchObject({
        code: 'BAD_REQUEST',
        message: 'This site is already Premium through your account plan.',
      });
      expect(mockCreateSession).not.toHaveBeenCalled();
    },
  );

  it.each(['ACCOUNT', 'MANUAL'])(
    'reaches checkout for a %s site while account plans are dark',
    async (planSource) => {
      const caller = createCaller(
        makeDb({ site: siteWith('PREMIUM', planSource) }),
      );
      const result = await caller.stripe.createCheckoutSession({
        siteId: 'site-1',
        priceId: 'price_monthly',
      });
      expect(result.url).toBe('https://checkout.test/x');
      expect(mockCreateSession).toHaveBeenCalledTimes(1);
    },
  );

  describe('bundle coupon', () => {
    // A user with existing subscriptions would get a bundle tier coupon.
    const withTier = () => {
      const db = makeDb();
      db.subscription.count.mockResolvedValue(3);
      return db;
    };

    it('sends no discounts when account plans are enabled', async () => {
      vi.mocked(accountPlansEnabled).mockReturnValue(true);
      await createCaller(withTier()).stripe.createCheckoutSession({
        siteId: 'site-1',
        priceId: 'price_monthly',
      });
      const args = mockCreateSession.mock.calls[0]![0] as any;
      expect(args.discounts).toBeUndefined();
    });

    it('still applies the bundle coupon when account plans are dark', async () => {
      await createCaller(withTier()).stripe.createCheckoutSession({
        siteId: 'site-1',
        priceId: 'price_monthly',
      });
      const args = mockCreateSession.mock.calls[0]![0] as any;
      expect(args.discounts).toEqual([{ coupon: 'coupon_b' }]);
    });
  });

  it('reaches checkout for a FREE site left with a MANUAL source', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    const caller = createCaller(makeDb({ site: siteWith('FREE', 'MANUAL') }));
    const result = await caller.stripe.createCheckoutSession({
      siteId: 'site-1',
      priceId: 'price_monthly',
    });
    expect(result.url).toBe('https://checkout.test/x');
  });
});

// ── Account billing procedures ────────────────────────────────────

const liveUltra = {
  userId: 'user-1',
  stripeCustomerId: 'cus_1',
  stripeSubscriptionId: 'sub_acct',
  plan: 'ULTRA',
  interval: 'year',
  status: 'active',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: new Date('2027-01-01T00:00:00Z'),
};

function makeAccountDb(
  opts: {
    account?: unknown;
    siteCount?: number;
    stripeCustomerId?: string | null;
    grant?: string;
    freeSites?: unknown[];
  } = {},
) {
  const db: any = {
    subscription: { count: vi.fn().mockResolvedValue(1) },
    site: {
      count: vi.fn().mockResolvedValue(opts.siteCount ?? 0),
      findMany: vi.fn().mockResolvedValue(opts.freeSites ?? []),
    },
    accountSubscription: {
      findUnique: vi
        .fn()
        .mockResolvedValue(
          opts.account === undefined ? liveUltra : opts.account,
        ),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue({
        stripeCustomerId:
          opts.stripeCustomerId === undefined ? 'cus_1' : opts.stripeCustomerId,
        accountPlanGrant: opts.grant ?? null,
      }),
    },
  };
  return db;
}

describe('stripe.getSiteBillingStatus', () => {
  const siteRow = (over: Record<string, unknown> = {}) => ({
    userId: 'owner-1',
    plan: 'PREMIUM',
    planSource: 'ACCOUNT',
    members: [{ userId: 'admin-1', role: 'ADMIN' }],
    ...over,
  });
  const dbFor = (site: unknown, account: unknown = null) => {
    const db = makeDb({ site, accountSubscription: account });
    return db;
  };

  it('gives an admin null and reads no plan data, without calling Stripe', async () => {
    const db = dbFor(siteRow(), { plan: 'UNLIMITED', status: 'active' });
    const result = await createCaller(
      db,
      'admin-1',
    ).stripe.getSiteBillingStatus({
      siteId: 'site-1',
    });
    expect(result).toBeNull();
    expect(db.accountSubscription.findUnique).not.toHaveBeenCalled();
    expect(stripe.customers.retrieve).not.toHaveBeenCalled();
    expect(stripe.prices.retrieve).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('gives the owner the planSource and plan, without calling Stripe', async () => {
    const db = dbFor(siteRow(), { plan: 'UNLIMITED', status: 'active' });
    const result = await createCaller(
      db,
      'owner-1',
    ).stripe.getSiteBillingStatus({ siteId: 'site-1' });
    expect(result).toEqual({
      siteCount: 2,
      planSource: 'ACCOUNT',
      accountPlan: 'UNLIMITED',
    });
    expect(db.accountSubscription.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'owner-1' } }),
    );
    expect(stripe.customers.retrieve).not.toHaveBeenCalled();
    expect(stripe.prices.retrieve).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('gives the owner no plan when the account plan does not cover sites', async () => {
    const result = await createCaller(
      dbFor(siteRow(), { plan: 'ULTRA', status: 'canceled' }),
      'owner-1',
    ).stripe.getSiteBillingStatus({ siteId: 'site-1' });
    expect(result).toEqual({
      siteCount: 2,
      planSource: 'ACCOUNT',
      accountPlan: null,
    });
  });

  it('gives the owner a granted plan with no subscription', async () => {
    const db = makeDb({ site: siteRow(), accountPlanGrant: 'UNLIMITED' });
    const result = await createCaller(
      db,
      'owner-1',
    ).stripe.getSiteBillingStatus({ siteId: 'site-1' });
    expect(result).toEqual({
      siteCount: 2,
      planSource: 'ACCOUNT',
      accountPlan: 'UNLIMITED',
    });
  });

  it('names a covering paid plan over a grant', async () => {
    const db = makeDb({
      site: siteRow(),
      accountSubscription: { plan: 'ULTRA', status: 'active' },
      accountPlanGrant: 'UNLIMITED',
    });
    const result = await createCaller(
      db,
      'owner-1',
    ).stripe.getSiteBillingStatus({ siteId: 'site-1' });
    expect(result).toEqual({
      siteCount: 2,
      planSource: 'ACCOUNT',
      accountPlan: 'ULTRA',
    });
  });

  it('denies a stranger', async () => {
    await expect(
      createCaller(dbFor(siteRow()), 'stranger').stripe.getSiteBillingStatus({
        siteId: 'site-1',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('stripe.getAccountPlan', () => {
  it('returns plan null and the site count for a user without a plan', async () => {
    const db = makeAccountDb({
      account: null,
      stripeCustomerId: null,
      siteCount: 2,
    });
    const result = await createCaller(db).stripe.getAccountPlan();
    expect(result).toMatchObject({
      enabled: false,
      plan: null,
      siteCount: 2,
      visitAllowance: ACCOUNT_PLAN_VISIT_ALLOWANCE,
      creditBalanceCents: 0,
    });
    expect(result).not.toHaveProperty('sites');
    expect(result).not.toHaveProperty('siteAllowance');
    expect(db.site.count).toHaveBeenCalledWith({
      where: { userId: 'user-1', isTemporary: false },
    });
    expect(stripe.customers.retrieve).not.toHaveBeenCalled();
  });

  it('reports the plan, the prices of both plans and the negated customer balance', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    vi.mocked(stripe.customers.retrieve).mockResolvedValue({
      id: 'cus_1',
      balance: -1234,
    } as any);
    vi.mocked(stripe.prices.retrieve).mockImplementation((async (
      id: string,
    ) => ({
      unit_amount: id === 'price_ultra_year_test' ? 60000 : 700,
      currency: 'usd',
    })) as any);
    const result = await createCaller(
      makeAccountDb({ siteCount: 3 }),
    ).stripe.getAccountPlan();
    expect(result).toMatchObject({
      enabled: true,
      plan: 'ULTRA',
      interval: 'year',
      status: 'active',
      cancelAtPeriodEnd: false,
      siteCount: 3,
      creditBalanceCents: 1234,
    });
    expect(result.prices.ULTRA.year).toEqual({ amount: 600, currency: 'USD' });
    expect(result.prices.UNLIMITED.month).toEqual({
      amount: 7,
      currency: 'USD',
    });
  });

  it("lists the Free sites Premium can be bought for, only the caller's own", async () => {
    const db = makeAccountDb({
      account: null,
      freeSites: [
        { id: 's1', projectName: 'one', subscription: null },
        {
          id: 's2',
          projectName: 'two',
          subscription: { status: 'canceled' },
        },
        {
          id: 's3',
          projectName: 'three',
          subscription: { status: 'past_due' },
        },
      ],
    });
    const result = await createCaller(db).stripe.getAccountPlan();
    expect(result.premium.sites).toEqual([
      { id: 's1', name: 'one' },
      { id: 's2', name: 'two' },
    ]);
    expect(db.site.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1', isTemporary: false, plan: 'FREE' },
      }),
    );
  });

  it('marks the plan live for an active subscription', async () => {
    const db = makeAccountDb();
    const result = await createCaller(db).stripe.getAccountPlan();
    expect(result.live).toBe(true);
  });

  it.each(['canceled', 'incomplete_expired'])(
    'marks a %s plan not live and keeps the credit',
    async (status) => {
      vi.mocked(stripe.customers.retrieve).mockResolvedValue({
        id: 'cus_1',
        balance: -500,
      } as any);
      const db = makeAccountDb({ account: { ...liveUltra, status } });
      const result = await createCaller(db).stripe.getAccountPlan();
      expect(result.live).toBe(false);
      expect(result.creditBalanceCents).toBe(500);
    },
  );

  it('reports a granted plan as live, with nothing to manage', async () => {
    const result = await createCaller(
      makeAccountDb({ account: null, grant: 'UNLIMITED', siteCount: 4 }),
    ).stripe.getAccountPlan();
    expect(result).toMatchObject({
      plan: 'UNLIMITED',
      granted: true,
      live: true,
      status: 'active',
      interval: null,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      siteCount: 4,
    });
  });

  it('shows a live paid plan over a grant, so it can still be managed', async () => {
    const result = await createCaller(
      makeAccountDb({ grant: 'UNLIMITED' }),
    ).stripe.getAccountPlan();
    expect(result).toMatchObject({ plan: 'ULTRA', granted: false, live: true });
  });

  it('shows a grant over a lapsed paid plan', async () => {
    const result = await createCaller(
      makeAccountDb({
        account: { ...liveUltra, status: 'canceled' },
        grant: 'UNLIMITED',
      }),
    ).stripe.getAccountPlan();
    expect(result).toMatchObject({
      plan: 'UNLIMITED',
      granted: true,
      live: true,
    });
  });

  it('has no plan and is not live without an account row', async () => {
    const result = await createCaller(
      makeAccountDb({ account: null }),
    ).stripe.getAccountPlan();
    expect(result.live).toBe(false);
  });

  it('logs at ERROR and returns 0 when the credit balance lookup fails', async () => {
    vi.mocked(stripe.customers.retrieve).mockRejectedValue(new Error('boom'));
    const result = await createCaller(makeAccountDb()).stripe.getAccountPlan();
    expect(result.creditBalanceCents).toBe(0);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      SeverityNumber.ERROR,
      expect.objectContaining({ stripeCustomerId: 'cus_1' }),
    );
  });
});

describe('stripe.getBundleInfo', () => {
  it('adds the site count and the Unlimited prices', async () => {
    vi.mocked(accountPlansEnabled).mockReturnValue(true);
    vi.mocked(stripe.prices.retrieve).mockResolvedValue({
      unit_amount: 700,
      currency: 'usd',
    } as any);
    const db = makeAccountDb({ siteCount: 5 });
    const result = await createCaller(db).stripe.getBundleInfo();
    expect(result.siteCount).toBe(5);
    expect(result.unlimitedPrices.year).toMatchObject({ currency: 'USD' });
    expect(db.site.count).toHaveBeenCalledWith({
      where: { userId: 'user-1', isTemporary: false },
    });
  });
});

describe('stripe.getAccountBillingPortal', () => {
  it('is NOT_FOUND without a Stripe customer', async () => {
    const db = makeAccountDb({ stripeCustomerId: null });
    await expect(
      createCaller(db).stripe.getAccountBillingPortal(),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
  });

  it('opens the portal for the session user customer', async () => {
    vi.mocked(stripe.billingPortal.sessions.create).mockResolvedValue({
      url: 'https://portal.test/x',
    } as any);
    const result = await createCaller(
      makeAccountDb(),
    ).stripe.getAccountBillingPortal();
    expect(result).toEqual({ url: 'https://portal.test/x' });
    const args = vi.mocked(stripe.billingPortal.sessions.create).mock
      .calls[0]![0] as any;
    expect(args.customer).toBe('cus_1');
    expect(args.return_url).toMatch(/\/settings\/billing$/);
    // The account-plans portal, never the default (which offers Premium).
    expect(args.configuration).toBe(ACCOUNT_PORTAL_CONFIG_IDS.test);
    expect(args.configuration).toMatch(/^bpc_/);
  });
});

describe('stripe.getBundleInfo', () => {
  it('prices Premium from premiumPriceId and hands the ids to the client', async () => {
    vi.mocked(premiumPriceId).mockImplementation(
      (interval) => `price_now_${interval}`,
    );
    vi.mocked(stripe.prices.retrieve).mockResolvedValue({
      unit_amount: 3600,
      currency: 'usd',
    } as any);
    const result = await createCaller(makeAccountDb()).stripe.getBundleInfo();
    expect(result.priceIds).toEqual({
      month: 'price_now_month',
      year: 'price_now_year',
    });
    expect(stripe.prices.retrieve).toHaveBeenCalledWith('price_now_year');
    expect(result.prices.year).toEqual({ amount: 36, currency: 'USD' });
  });
});
