import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: {} }));

vi.mock('@/server/db', () => {
  const db = {
    site: { findUnique: vi.fn(), updateMany: vi.fn() },
    subscription: { deleteMany: vi.fn(), create: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
  };
  return { default: db };
});

vi.mock('@/lib/stripe', () => ({
  FLOWERSHOW_PLATFORM: 'flowershow',
  stripe: {
    coupons: { retrieve: vi.fn(), create: vi.fn() },
    customers: { create: vi.fn() },
    subscriptions: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn() },
    checkout: { sessions: { list: vi.fn(), expire: vi.fn() } },
  },
}));

vi.mock('@/lib/checkout', () => ({ LINK_LIFETIME_S: 3600 }));
vi.mock('@/lib/site-plans', () => ({ reconcileUserSitePlans: vi.fn() }));

import { env } from '@/env.mjs';
import { PREMIUM_PRICE_IDS } from '@/lib/account-plans';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import { stripe } from '@/lib/stripe';
import prisma from '@/server/db';
import { applyBlocked, grantPremium, parseArgs } from './grant-premium';

const PRICE = PREMIUM_PRICE_IDS.test.year as string;
const NOW = Date.UTC(2026, 11, 30);
const DAY = 86_400;
const START = NOW / 1000;
const END = START + 365 * DAY;

const freeSite = {
  id: 'site-1',
  projectName: 'notes',
  userId: 'user-1',
  plan: 'FREE',
  planSource: null,
  isTemporary: false,
  subscription: null,
  user: {
    email: 'ada@example.com',
    name: 'Ada',
    accountPlanGrant: null,
    accountSubscription: null,
  },
};
// The row can be behind Stripe: only its id is trusted.
const oldRow = { status: 'active', stripeSubscriptionId: 'sub_old' };
// A paid monthly subscription, cancelled, with 20 days left.
const paidEnding = {
  id: 'sub_old',
  status: 'active',
  cancel_at_period_end: true,
  start_date: START - 300 * DAY,
  current_period_start: START - 10 * DAY,
  current_period_end: START + 20 * DAY,
  metadata: {},
};
const stripeGrant = {
  id: 'sub_grant',
  status: 'active',
  cancel_at_period_end: true,
  start_date: START,
  current_period_start: START,
  current_period_end: END,
  latest_invoice: { total: 0 },
  items: { data: [{ price: { id: PRICE, recurring: { interval: 'year' } } }] },
  metadata: { grant: 'why-cancelled' },
};

// The site as first read, then as read back after the reconcile.
const siteIs = (
  over: Record<string, unknown> = {},
  after: Record<string, unknown> = { plan: 'PREMIUM', planSource: 'SITE' },
) =>
  vi
    .mocked(prisma.site.findUnique)
    .mockReset()
    .mockResolvedValueOnce({ ...freeSite, ...over } as never)
    .mockResolvedValue(after as never);
// What Stripe holds, by subscription id.
const stripeHas = (subscriptions: Record<string, unknown>) =>
  vi.mocked(stripe.subscriptions.retrieve).mockImplementation((async (
    id: string,
  ) => {
    if (!subscriptions[id]) throw new Error(`No such subscription: ${id}`);
    return subscriptions[id];
  }) as never);
// What Stripe says about the subscription in the site's row (sub_old), and
// the grant as it is read back.
const stripeSays = (
  existing: Record<string, unknown>,
  grant: Record<string, unknown> = stripeGrant,
) => stripeHas({ sub_old: existing, sub_grant: grant });
// This site's checkouts, as each listing finds them.
const checkouts = (...listings: Record<string, unknown>[][]) => {
  const list = vi.mocked(stripe.checkout.sessions.list).mockReset();
  listings.forEach((sessions, at) => {
    const listing = () =>
      (async function* () {
        yield* sessions;
      })() as never;
    if (at === listings.length - 1) list.mockImplementation(listing);
    else list.mockImplementationOnce(listing);
  });
};
const openLink = {
  id: 'cs_this',
  status: 'open',
  metadata: { siteId: 'site-1' },
};
const paidLink = {
  id: 'cs_paid',
  status: 'complete',
  subscription: 'sub_paid',
  metadata: { siteId: 'site-1' },
};
const grant = (apply = true) =>
  grantPremium(
    { siteId: 'site-1', label: 'why-cancelled', priceId: PRICE, apply },
    NOW,
  );
const printed = () =>
  vi
    .mocked(console.log)
    .mock.calls.map(([line]) => line)
    .join('\n');
const order = (fn: unknown) =>
  vi.mocked(fn as () => void).mock.invocationCallOrder[0] ?? 0;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  siteIs();
  checkouts([]);
  vi.mocked(reconcileUserSitePlans).mockResolvedValue({ changed: [] });
  vi.mocked(stripe.coupons.retrieve).mockResolvedValue({
    percent_off: 100,
    duration: 'once',
  } as never);
  vi.mocked(stripe.customers.create).mockResolvedValue({
    id: 'cus_new',
  } as never);
  vi.mocked(stripe.subscriptions.create).mockResolvedValue({
    id: 'sub_grant',
  } as never);
  stripeHas({ sub_grant: stripeGrant });
});

// Nothing was made in Stripe and nothing was written.
function expectUntouched() {
  expect(stripe.customers.create).not.toHaveBeenCalled();
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
}

describe('grantPremium', () => {
  it('makes a free subscription that ends by itself, for a customer with no card', async () => {
    expect(await grant()).toBe(true);

    expect(stripe.customers.create).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ada@example.com' }),
      { idempotencyKey: 'grant-customer:site-1:why-cancelled' },
    );
    expect(stripe.subscriptions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: 'cus_new',
        items: [{ price: PRICE }],
        discounts: [{ coupon: 'flowershow-granted-premium' }],
        cancel_at_period_end: true,
        metadata: {
          platform: 'flowershow',
          siteId: 'site-1',
          userId: 'user-1',
          grant: 'why-cancelled',
        },
      }),
      { idempotencyKey: 'grant-subscription:site-1:why-cancelled' },
    );
  });

  it('writes the row the webhook will find in one transaction, then reconciles the owner', async () => {
    await grant();

    expect(prisma.subscription.deleteMany).not.toHaveBeenCalled();
    expect(prisma.subscription.create).toHaveBeenCalledWith({
      data: {
        siteId: 'site-1',
        stripeCustomerId: 'cus_new',
        stripeSubscriptionId: 'sub_grant',
        stripePriceId: PRICE,
        status: 'active',
        interval: 'year',
        currentPeriodStart: new Date(START * 1000),
        currentPeriodEnd: new Date(END * 1000),
        cancelAtPeriodEnd: true,
      },
    });
    expect(prisma.site.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(reconcileUserSitePlans).toHaveBeenCalledWith('user-1');
    expect(order(reconcileUserSitePlans)).toBeGreaterThan(
      order(prisma.$transaction),
    );
  });

  it('writes nothing and makes nothing in a dry run', async () => {
    expect(await grant(false)).toBe(true);

    expectUntouched();
    expect(stripe.coupons.create).not.toHaveBeenCalled();
    expect(reconcileUserSitePlans).not.toHaveBeenCalled();
  });

  it('hands a manual grant over, so it ends when the subscription ends', async () => {
    siteIs({ plan: 'PREMIUM', planSource: 'MANUAL' });

    await grant();

    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'site-1', plan: 'PREMIUM', planSource: 'MANUAL' },
      data: { planSource: 'SITE' },
    });
  });

  it('replaces only the row it read, so a checkout paid meanwhile is not lost', async () => {
    siteIs({ subscription: { ...oldRow, status: 'canceled' } });

    await grant();

    expect(prisma.subscription.deleteMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1', stripeSubscriptionId: 'sub_old' },
    });
  });

  it.each([
    ['Free', { plan: 'FREE', planSource: null }],
    // Made a manual grant during the run: it would never end.
    ['a manual grant', { plan: 'PREMIUM', planSource: 'MANUAL' }],
  ])('fails when the site is %s at the end', async (_name, after) => {
    siteIs({}, after);

    await expect(grant()).rejects.toThrow(/not PREMIUM\/SITE/);
  });

  it('says which of the owner’s other sites changed plan', async () => {
    vi.mocked(reconcileUserSitePlans).mockResolvedValue({
      changed: [{ id: 'site-2', plan: 'FREE', planSource: null }],
    });

    await grant();

    expect(printed()).toContain('Site site-2 set to FREE/-');
  });

  describe('when the row cannot be written', () => {
    beforeEach(() => {
      vi.mocked(prisma.$transaction).mockRejectedValue(
        new Error('Unique constraint failed'),
      );
    });

    it('cancels the new subscription, which nothing would ever end', async () => {
      vi.mocked(prisma.subscription.findUnique).mockResolvedValue(null);

      await expect(grant()).rejects.toThrow(/cancelled it in Stripe/);

      expect(stripe.subscriptions.cancel).toHaveBeenCalledWith('sub_grant');
      expect(reconcileUserSitePlans).not.toHaveBeenCalled();
    });

    it('keeps the grant and finishes when the same command, run at the same moment, recorded it', async () => {
      vi.mocked(prisma.subscription.findUnique).mockResolvedValue({
        id: 'row-1',
      } as never);

      expect(await grant()).toBe(true);

      expect(prisma.subscription.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { stripeSubscriptionId: 'sub_grant' },
        }),
      );
      expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
      expect(reconcileUserSitePlans).toHaveBeenCalledWith('user-1');
    });

    it('cancels nothing when it cannot see whether the grant is recorded', async () => {
      vi.mocked(prisma.subscription.findUnique).mockRejectedValue(
        new Error('Connection closed'),
      );

      await expect(grant()).rejects.toThrow(/nothing cancelled/);

      expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    });

    it('names the subscription when it cannot cancel it either', async () => {
      vi.mocked(prisma.subscription.findUnique).mockResolvedValue(null);
      vi.mocked(stripe.subscriptions.cancel).mockRejectedValue(
        new Error('Stripe is down'),
      );

      await expect(grant()).rejects.toThrow(
        /sub_grant and could not cancel it/,
      );
    });
  });

  describe('checkouts for the site', () => {
    it('closes an open link before making anything, and leaves other sites’ links', async () => {
      checkouts([
        openLink,
        { id: 'cs_other', status: 'open', metadata: { siteId: 'site-2' } },
      ]);

      await grant();

      expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_this');
      expect(stripe.checkout.sessions.expire).not.toHaveBeenCalledWith(
        'cs_other',
      );
      expect(order(stripe.checkout.sessions.expire)).toBeLessThan(
        order(stripe.customers.create),
      );
    });

    it('leaves links open in a dry run', async () => {
      checkouts([openLink]);

      expect(await grant(false)).toBe(true);

      expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    });

    it('refuses when one was paid and the webhook has not recorded it yet', async () => {
      checkouts([paidLink]);
      stripeHas({ sub_paid: { status: 'active' }, sub_grant: stripeGrant });

      expect(await grant()).toBe(false);

      expect(printed()).toMatch(/sub_paid is not recorded yet/);
      expectUntouched();
    });

    it('goes ahead when the paid one is the subscription the site already has', async () => {
      // A monthly plan bought within the hour and set to end: recorded, and
      // taken over.
      siteIs({ plan: 'PREMIUM', planSource: 'SITE', subscription: oldRow });
      stripeSays(paidEnding, {
        ...stripeGrant,
        metadata: { grant: 'why-cancelled', replaces: 'sub_old' },
      });
      checkouts([{ ...paidLink, subscription: 'sub_old' }]);

      expect(await grant()).toBe(true);
    });

    it('fails loudly when one was paid while the grant was being made', async () => {
      checkouts([], [paidLink]);
      stripeHas({ sub_paid: { status: 'active' }, sub_grant: stripeGrant });

      await expect(grant()).rejects.toThrow(
        /sub_paid was charged and is not recorded/,
      );
    });

    it('says to run again when a link cannot be closed', async () => {
      checkouts([openLink]);
      vi.mocked(stripe.checkout.sessions.expire).mockRejectedValue(
        new Error('Only Checkout Sessions with a status in ["open"]'),
      );

      await expect(grant()).rejects.toThrow(/run the same command again/);

      expectUntouched();
    });
  });

  describe('a site with a paid subscription that is running out', () => {
    const grantOver = {
      ...stripeGrant,
      metadata: { grant: 'why-cancelled', replaces: 'sub_old' },
    };
    beforeEach(() => {
      siteIs({ plan: 'PREMIUM', planSource: 'SITE', subscription: oldRow });
      stripeSays(paidEnding, grantOver);
    });

    it('takes it over in its last month and cancels the paid one after the row is replaced', async () => {
      expect(await grant()).toBe(true);

      expect(printed()).toContain('runs until 2027-01-19');
      expect(stripe.subscriptions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ replaces: 'sub_old' }),
        }),
        expect.anything(),
      );
      expect(prisma.subscription.deleteMany).toHaveBeenCalledWith({
        where: { siteId: 'site-1', stripeSubscriptionId: 'sub_old' },
      });
      expect(stripe.subscriptions.cancel).toHaveBeenCalledWith('sub_old', {
        prorate: false,
      });
      expect(order(stripe.subscriptions.cancel)).toBeGreaterThan(
        order(prisma.$transaction),
      );
    });

    it('refuses while more than a month of paid time is left', async () => {
      stripeSays({ ...paidEnding, current_period_end: START + 300 * DAY });

      expect(await grant()).toBe(false);

      expect(printed()).toMatch(/paid time is not lost/);
      expectUntouched();
    });

    it('refuses a customer who reactivated, whatever the row says', async () => {
      stripeSays({ ...paidEnding, cancel_at_period_end: false });

      expect(await grant()).toBe(false);

      expect(printed()).toMatch(/not ending/);
      expectUntouched();
    });

    it('replaces a row Stripe has already ended without cancelling anything', async () => {
      stripeSays({ ...paidEnding, status: 'canceled' });

      expect(await grant()).toBe(true);

      expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
      expect(prisma.subscription.create).toHaveBeenCalled();
    });
  });

  describe('a site that already has a grant', () => {
    beforeEach(() => {
      siteIs({ plan: 'FREE', subscription: oldRow });
      stripeSays(stripeGrant);
    });

    it('refuses, and brings the plan in line after a run that stopped halfway', async () => {
      expect(await grant()).toBe(false);

      expect(printed()).toContain('already granted (why-cancelled) until');
      expectUntouched();
      expect(reconcileUserSitePlans).toHaveBeenCalledWith('user-1');
    });

    it('finishes a takeover that stopped after the row was written', async () => {
      siteIs({
        plan: 'PREMIUM',
        planSource: 'SITE',
        subscription: { status: 'active', stripeSubscriptionId: 'sub_grant' },
      });
      stripeHas({
        sub_grant: {
          ...stripeGrant,
          metadata: { grant: 'why-cancelled', replaces: 'sub_old' },
        },
        sub_old: paidEnding,
      });
      checkouts([openLink]);

      expect(await grant()).toBe(false);

      expect(stripe.subscriptions.cancel).toHaveBeenCalledWith('sub_old', {
        prorate: false,
      });
      expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_this');
      expect(printed()).toContain('Cancelled the paid subscription sub_old');
      expect(stripe.subscriptions.create).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('changes nothing in a dry run', async () => {
      expect(await grant(false)).toBe(false);

      expect(reconcileUserSitePlans).not.toHaveBeenCalled();
    });

    it('treats it as a paid subscription once it has renewed', async () => {
      stripeSays({
        ...stripeGrant,
        cancel_at_period_end: false,
        current_period_start: END,
        current_period_end: END + 365 * DAY,
      });

      expect(await grant()).toBe(false);

      expect(printed()).toMatch(/not ending/);
    });
  });

  it.each([
    ['a site that does not exist', null, /no site/],
    ['a temporary site', { isTemporary: true }, /no site/],
    [
      'an owner with no email',
      { user: { ...freeSite.user, email: null } },
      /no email/,
    ],
    [
      'an owner with a paid account plan',
      { user: { ...freeSite.user, accountSubscription: { status: 'active' } } },
      /account plan/,
    ],
    [
      'an owner with a granted account plan',
      { user: { ...freeSite.user, accountPlanGrant: 'UNLIMITED' } },
      /account plan/,
    ],
  ])('refuses %s', async (_name, site, why) => {
    if (site) siteIs(site);
    else vi.mocked(prisma.site.findUnique).mockReset().mockResolvedValue(null);

    expect(await grant()).toBe(false);

    expect(printed()).toMatch(why);
    expectUntouched();
  });

  it('refuses a monthly price: a month could end before the paid time it replaces', async () => {
    expect(
      await grantPremium({
        siteId: 'site-1',
        label: 'why-cancelled',
        priceId: PREMIUM_PRICE_IDS.test.month as string,
        apply: true,
      }),
    ).toBe(false);

    expectUntouched();
  });

  it.each([
    ['was charged', { latest_invoice: { total: 3600 } }, /site not changed/],
    ['is not set to end', { cancel_at_period_end: false }, /site not changed/],
    // A repeated call hands back the subscription of an earlier run.
    ['was cancelled since', { status: 'canceled' }, /use another label/],
  ])(
    'leaves the site alone when the subscription %s',
    async (_name, over, why) => {
      vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
        ...stripeGrant,
        ...over,
      } as never);

      await expect(grant()).rejects.toThrow(why);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(reconcileUserSitePlans).not.toHaveBeenCalled();
    },
  );

  it('makes the coupon the first time, 100% off and once only', async () => {
    vi.mocked(stripe.coupons.retrieve).mockRejectedValue({
      code: 'resource_missing',
    });
    vi.mocked(stripe.coupons.create).mockResolvedValue({
      percent_off: 100,
      duration: 'once',
    } as never);

    await grant();

    expect(stripe.coupons.create).toHaveBeenCalledWith(
      expect.objectContaining({ percent_off: 100, duration: 'once' }),
    );
  });

  it('stops on a coupon that would keep Premium free after the owner reactivates', async () => {
    vi.mocked(stripe.coupons.retrieve).mockResolvedValue({
      percent_off: 100,
      duration: 'forever',
    } as never);

    await expect(grant()).rejects.toThrow(/not 100% off, once/);

    expectUntouched();
  });
});

describe('parseArgs', () => {
  it('is a dry run on the yearly price unless told otherwise', () => {
    expect(parseArgs(['site-1', 'why-cancelled'])).toEqual({
      siteId: 'site-1',
      label: 'why-cancelled',
      priceId: PRICE,
      apply: false,
    });
    expect(
      parseArgs(['site-1', '--price', 'price_x', 'why-cancelled', '--apply']),
    ).toEqual({
      siteId: 'site-1',
      label: 'why-cancelled',
      priceId: 'price_x',
      apply: true,
    });
  });

  it.each([
    ['no label', ['site-1']],
    [
      'a mistyped flag where the label goes',
      ['site-1', '--dry-run', '--apply'],
    ],
    ['a label that is not lower case with dashes', ['site-1', 'Why Cancelled']],
    ['an argument too many', ['site-1', 'why-cancelled', 'list.tsv']],
    ['--price with no id', ['site-1', 'why-cancelled', '--price']],
  ])('refuses %s', (_name, argv) => {
    expect(() => parseArgs(argv)).toThrow(/Usage/);
  });
});

describe('applyBlocked', () => {
  const production = {
    STRIPE_SECRET_KEY: 'sk_live_x',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    PROJECT_ID_VERCEL: 'prj',
    AUTH_BEARER_TOKEN: 'token',
  };
  const withEnv = (values: Record<string, string>) => {
    for (const key of Object.keys(env)) delete (env as never)[key];
    Object.assign(env, values);
  };

  it('allows production with the live key and Vercel access', () => {
    withEnv(production);
    expect(applyBlocked('db.example.com')).toBeNull();
  });

  it('blocks a test key on a database that is not local: that Premium would never end', () => {
    withEnv({ ...production, STRIPE_SECRET_KEY: 'sk_test_x' });
    expect(applyBlocked('db.example.com')).toMatch(/live Stripe key/);
  });

  it('blocks production without Vercel access', () => {
    withEnv({ ...production, AUTH_BEARER_TOKEN: '' });
    expect(applyBlocked('db.example.com')).toMatch(/AUTH_BEARER_TOKEN/);
  });

  it('allows a local database, for a Stripe sandbox', () => {
    withEnv({ STRIPE_SECRET_KEY: 'sk_test_x' });
    expect(applyBlocked('localhost')).toBeNull();
  });

  it('blocks the live key on a local database: it would cancel real subscriptions', () => {
    withEnv({ STRIPE_SECRET_KEY: 'sk_live_x' });
    expect(applyBlocked('localhost')).toMatch(/test key/);
  });

  it('blocks a production env on a local host: production through a tunnel', () => {
    withEnv({ ...production, STRIPE_SECRET_KEY: 'sk_test_x' });
    expect(applyBlocked('127.0.0.1')).toMatch(/not production/);
  });
});
