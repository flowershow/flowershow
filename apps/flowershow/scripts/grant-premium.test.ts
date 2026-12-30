import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: {} }));

vi.mock('@/server/db', () => {
  const db = {
    site: { findUnique: vi.fn(), updateMany: vi.fn() },
    subscription: { deleteMany: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  };
  return { default: db };
});

vi.mock('@/lib/stripe', () => ({
  FLOWERSHOW_PLATFORM: 'flowershow',
  stripe: {
    coupons: { retrieve: vi.fn(), create: vi.fn() },
    customers: { create: vi.fn() },
    subscriptions: { create: vi.fn(), retrieve: vi.fn() },
  },
}));

vi.mock('@/lib/site-plans', () => ({ reconcileUserSitePlans: vi.fn() }));

import { PREMIUM_PRICE_IDS } from '@/lib/account-plans';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import { stripe } from '@/lib/stripe';
import prisma from '@/server/db';
import { grantPremium } from './grant-premium';

const PRICE = PREMIUM_PRICE_IDS.test.year as string;
const PERIOD_END = Date.UTC(2027, 11, 30) / 1000;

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
const endingRow = {
  status: 'active',
  cancelAtPeriodEnd: true,
  currentPeriodEnd: new Date('2027-01-27T00:00:00Z'),
  stripeSubscriptionId: 'sub_old',
};
const stripeGrant = {
  id: 'sub_grant',
  status: 'active',
  cancel_at_period_end: true,
  current_period_start: PERIOD_END - 365 * 86400,
  current_period_end: PERIOD_END,
  latest_invoice: { total: 0 },
  items: { data: [{ price: { id: PRICE, recurring: { interval: 'year' } } }] },
  metadata: { grant: 'why-cancelled' },
};

const siteIs = (over: Record<string, unknown> = {}) =>
  vi
    .mocked(prisma.site.findUnique)
    .mockResolvedValue({ ...freeSite, ...over } as never);
const grant = (apply = true) =>
  grantPremium({
    siteId: 'site-1',
    label: 'why-cancelled',
    priceId: PRICE,
    apply,
  });
const printed = () =>
  vi
    .mocked(console.log)
    .mock.calls.map(([line]) => line)
    .join('\n');

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  siteIs();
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
  vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue(
    stripeGrant as never,
  );
});

// Nothing was made in Stripe and nothing was written.
function expectUntouched() {
  expect(stripe.customers.create).not.toHaveBeenCalled();
  expect(stripe.subscriptions.create).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
  expect(reconcileUserSitePlans).not.toHaveBeenCalled();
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

  it('writes the row the webhook will find, then reconciles the owner', async () => {
    await grant();

    expect(prisma.subscription.deleteMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1' },
    });
    expect(prisma.subscription.create).toHaveBeenCalledWith({
      data: {
        siteId: 'site-1',
        stripeCustomerId: 'cus_new',
        stripeSubscriptionId: 'sub_grant',
        stripePriceId: PRICE,
        status: 'active',
        interval: 'year',
        currentPeriodStart: new Date((PERIOD_END - 365 * 86400) * 1000),
        currentPeriodEnd: new Date(PERIOD_END * 1000),
        cancelAtPeriodEnd: true,
      },
    });
    expect(prisma.site.updateMany).not.toHaveBeenCalled();
    expect(reconcileUserSitePlans).toHaveBeenCalledWith('user-1');
  });

  it('writes nothing and makes nothing in a dry run', async () => {
    expect(await grant(false)).toBe(true);

    expectUntouched();
    expect(stripe.coupons.create).not.toHaveBeenCalled();
  });

  it('hands a manual grant over, so it ends when the subscription ends', async () => {
    siteIs({ plan: 'PREMIUM', planSource: 'MANUAL' });

    await grant();

    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'site-1', plan: 'PREMIUM', planSource: 'MANUAL' },
      data: { planSource: 'SITE' },
    });
  });

  it('takes over from a paid subscription that is running out', async () => {
    siteIs({ plan: 'PREMIUM', planSource: 'SITE', subscription: endingRow });
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce({
      metadata: {},
    } as never);

    expect(await grant()).toBe(true);

    expect(printed()).toContain('runs until 2027-01-27');
    expect(prisma.subscription.create).toHaveBeenCalled();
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
    [
      'a paying customer',
      { subscription: { ...endingRow, cancelAtPeriodEnd: false } },
      /not ending/,
    ],
  ])('refuses %s', async (_name, site, why) => {
    if (site) siteIs(site);
    else vi.mocked(prisma.site.findUnique).mockResolvedValue(null);

    expect(await grant()).toBe(false);

    expect(printed()).toMatch(why);
    expectUntouched();
  });

  it('refuses a site that already has a grant', async () => {
    siteIs({ plan: 'PREMIUM', planSource: 'SITE', subscription: endingRow });
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValueOnce({
      metadata: { grant: 'why-cancelled' },
    } as never);

    expect(await grant()).toBe(false);

    expect(printed()).toContain('already granted (why-cancelled) until');
    expectUntouched();
  });

  it('refuses a price that is not a Premium price', async () => {
    expect(
      await grantPremium({
        siteId: 'site-1',
        label: 'why-cancelled',
        priceId: 'price_something_else',
        apply: true,
      }),
    ).toBe(false);

    expectUntouched();
  });

  it.each([
    ['was charged', { latest_invoice: { total: 3600 } }],
    ['is not set to end', { cancel_at_period_end: false }],
    // A repeated call can hand back a subscription cancelled since.
    ['is over', { status: 'canceled' }],
  ])('leaves the site alone when the subscription %s', async (_name, over) => {
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      ...stripeGrant,
      ...over,
    } as never);

    await expect(grant()).rejects.toThrow(/site not changed/);

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(reconcileUserSitePlans).not.toHaveBeenCalled();
  });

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

  it('stops on a coupon that would keep Premium free after the owner un-cancels', async () => {
    vi.mocked(stripe.coupons.retrieve).mockResolvedValue({
      percent_off: 100,
      duration: 'forever',
    } as never);

    await expect(grant()).rejects.toThrow(/not 100% off, once/);

    expectUntouched();
  });
});
