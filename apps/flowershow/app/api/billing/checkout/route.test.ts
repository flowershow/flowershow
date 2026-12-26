// @vitest-environment node
import {
  CreateCheckoutResponseSchema,
  ManageBillingErrorSchema,
} from '@flowershow/api-contract';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/cli-auth', () => ({
  checkCliVersion: vi.fn(() => null),
  getClientInfo: vi.fn(() => ({ client_type: 'cli', client_version: '1' })),
  validateAccessToken: vi.fn(),
}));
vi.mock('@/lib/account-billing', () => ({
  getOrCreateStripeCustomer: vi.fn(async () => 'cus_1'),
}));
vi.mock('@/lib/stripe', () => ({
  FLOWERSHOW_PLATFORM: 'flowershow',
  stripe: {
    checkout: { sessions: { create: vi.fn() } },
    prices: { retrieve: vi.fn() },
  },
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));
vi.mock('@/server/db', () => ({
  default: {
    site: { findUnique: vi.fn() },
    subscription: { findUnique: vi.fn(), count: vi.fn(async () => 0) },
    accountSubscription: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

import { ACCOUNT_PRICE_IDS, PREMIUM_PRICE_IDS } from '@/lib/account-plans';
import { validateAccessToken } from '@/lib/cli-auth';
import { stripe } from '@/lib/stripe';
import prisma from '@/server/db';
import { POST } from './route';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const create = m(stripe.checkout.sessions.create);
const post = (body: unknown) =>
  POST(
    new NextRequest('http://localhost/api/billing/checkout', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );
const PREMIUM = { plan: 'premium', interval: 'month', siteId: 's1' };
const site = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  userId: 'u1',
  plan: 'FREE',
  planSource: null,
  members: [{ userId: 'admin', role: 'ADMIN' }],
  user: { email: 'a@x.org' },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date('2027-01-01T10:10:00Z'), toFake: ['Date'] });
  m(validateAccessToken).mockResolvedValue({ userId: 'u1' });
  m(prisma.site.findUnique).mockResolvedValue(site());
  m(prisma.subscription.findUnique).mockResolvedValue(null);
  m(prisma.accountSubscription.findUnique).mockResolvedValue(null);
  m(prisma.user.findUnique).mockResolvedValue({
    id: 'u1',
    email: 'a@x.org',
    stripeCustomerId: null,
    accountPlanGrant: null,
  });
  create.mockResolvedValue({ url: 'https://checkout.stripe.test/x' });
  m(stripe.prices.retrieve).mockResolvedValue({
    unit_amount: 500,
    currency: 'usd',
  });
});

describe('POST /api/billing/checkout', () => {
  it('gives a payment link for one site', async () => {
    const res = await post(PREMIUM);
    expect(res.status).toBe(200);
    expect(CreateCheckoutResponseSchema.parse(await res.json())).toEqual({
      ...PREMIUM,
      alreadyPremium: false,
      checkoutUrl: 'https://checkout.stripe.test/x',
      amount: 5,
      currency: 'USD',
      expiresAt: '2027-01-01T11:01:00.000Z',
    });
    expect(create.mock.calls[0]![0]).toMatchObject({
      mode: 'subscription',
      line_items: [{ price: PREMIUM_PRICE_IDS.test.month, quantity: 1 }],
      metadata: { siteId: 's1', platform: 'flowershow' },
    });
  });

  it('gives a payment link for an account plan', async () => {
    const res = await post({ plan: 'unlimited', interval: 'year' });
    expect((await res.json()).checkoutUrl).toBe(
      'https://checkout.stripe.test/x',
    );
    expect(create.mock.calls[0]![0]).toMatchObject({
      customer: 'cus_1',
      line_items: [{ price: ACCOUNT_PRICE_IDS.test.UNLIMITED.year }],
      metadata: { kind: 'account', userId: 'u1' },
    });
  });

  it('reuses one session for the same purchase within the half hour', async () => {
    const key = () => create.mock.lastCall![1].idempotencyKey;
    await post(PREMIUM);
    const first = key();
    vi.setSystemTime(new Date('2027-01-01T10:29:59Z'));
    await post(PREMIUM);
    expect(key()).toBe(first);
    // At least Stripe's minimum of 30 minutes is left.
    expect(
      create.mock.lastCall![0].expires_at * 1000 - Date.now(),
    ).toBeGreaterThan(30 * 60_000);
    await post({ ...PREMIUM, interval: 'year' });
    expect(key()).not.toBe(first);
    vi.setSystemTime(new Date('2027-01-01T10:30:00Z'));
    await post(PREMIUM);
    expect(key()).not.toBe(first);
  });

  it.each([
    [{}],
    [{ plan: 'premium', interval: 'month' }],
    [{ plan: 'unlimited', interval: 'month', siteId: 's1' }],
    [{ ...PREMIUM, interval: 'week' }],
    [{ ...PREMIUM, plan: 'gold' }],
  ])('rejects %j', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('needs a token, a site and its owner', async () => {
    m(validateAccessToken).mockResolvedValue(null);
    expect((await post(PREMIUM)).status).toBe(401);
    for (const userId of ['admin', 'stranger']) {
      m(validateAccessToken).mockResolvedValue({ userId });
      expect((await post(PREMIUM)).status).toBe(403);
    }
    m(prisma.site.findUnique).mockResolvedValue(null);
    expect((await post(PREMIUM)).status).toBe(404);
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['SITE', 'ACCOUNT', 'MANUAL', null])(
    'has nothing to sell for a site that is Premium through %s',
    async (planSource) => {
      m(prisma.site.findUnique).mockResolvedValue(
        site({ plan: 'PREMIUM', planSource }),
      );
      expect(await (await post(PREMIUM)).json()).toMatchObject({
        alreadyPremium: true,
        checkoutUrl: null,
      });
      expect(create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['UNLIMITED', 'unlimited', true],
    ['ULTRA', 'unlimited', true],
    ['UNLIMITED', 'ultra', false],
  ])('on %s, asking for %s: covered is %s', async (has, plan, isCovered) => {
    const ask = () => post({ plan, interval: 'month' });
    const check = async () => {
      const res = await ask();
      if (isCovered) {
        expect((await res.json()).alreadyPremium).toBe(true);
      } else {
        expect(res.status).toBe(409);
        const body = ManageBillingErrorSchema.parse(await res.json());
        expect(body.billingUrl).toContain('/settings/billing');
      }
    };
    m(prisma.accountSubscription.findUnique).mockResolvedValue({
      plan: has,
      status: 'active',
    });
    await check();
    m(prisma.accountSubscription.findUnique).mockResolvedValue(null);
    m(prisma.user.findUnique).mockResolvedValue({
      id: 'u1',
      accountPlanGrant: has,
    });
    await check();
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['unpaid', 'incomplete', 'past_due'])(
    'never sells a second subscription next to one that is %s',
    async (status) => {
      m(prisma.subscription.findUnique).mockResolvedValue({ status });
      const res = await post(PREMIUM);
      expect(res.status).toBe(409);
      expect((await res.json()).billingUrl).toContain('/site/s1/settings');
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('reports Stripe being down as 502', async () => {
    create.mockRejectedValue(
      Object.assign(new Error('x'), { type: 'StripeConnectionError' }),
    );
    const res = await post(PREMIUM);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('payment_unavailable');
  });
});
