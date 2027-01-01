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
    checkout: {
      sessions: { create: vi.fn(), expire: vi.fn(), list: vi.fn(() => []) },
    },
    subscriptions: { retrieve: vi.fn() },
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
vi.mock('@/server/db', () => {
  const db: any = {
    $queryRaw: vi.fn(),
    site: { findUnique: vi.fn() },
    subscription: { findUnique: vi.fn(), count: vi.fn(async () => 0) },
    accountSubscription: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  db.$transaction = vi.fn((fn: any) => fn(db));
  return { default: db };
});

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
  projectName: 'notes',
  subscription: null,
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
  m(prisma.$queryRaw).mockResolvedValue([{ locked: true }]);
  m(stripe.checkout.sessions.list).mockReturnValue([]);
  create.mockImplementation(async (params: any) => ({
    url: 'https://checkout.stripe.test/x',
    expires_at: params.expires_at,
  }));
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
      expiresAt: '2027-01-01T11:10:00.000Z',
      endsAt: null,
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

  describe('at most one link that can be paid', () => {
    const offer = (interval: 'month' | 'year') =>
      `${PREMIUM_PRICE_IDS.test[interval]}:`;
    const session = (over: Record<string, unknown> = {}) => ({
      id: 'cs_old',
      client_reference_id: 's1',
      status: 'open',
      url: 'https://checkout.stripe.test/old',
      expires_at: Date.parse('2027-01-01T11:00:00Z') / 1000,
      metadata: { platform: 'flowershow', offer: offer('month') },
      subscription: null,
      ...over,
    });
    const expire = m(stripe.checkout.sessions.expire);
    const recent = (...sessions: unknown[]) =>
      m(stripe.checkout.sessions.list).mockReturnValue(sessions);

    it('returns the open one for the same price', async () => {
      recent(session());
      const body = await (await post(PREMIUM)).json();
      expect(body.checkoutUrl).toBe('https://checkout.stripe.test/old');
      expect(body.expiresAt).toBe('2027-01-01T11:00:00.000Z');
      expect(create).not.toHaveBeenCalled();
      expect(expire).not.toHaveBeenCalled();
    });

    it('closes the open one for another price first', async () => {
      recent(session());
      await post({ ...PREMIUM, interval: 'year' });
      expect(expire).toHaveBeenCalledWith('cs_old');
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]![0].metadata.offer).toBe(offer('year'));
    });

    it('sells nothing when the old one cannot be closed', async () => {
      recent(session());
      expire.mockRejectedValueOnce(
        Object.assign(new Error('x'), { type: 'StripeInvalidRequestError' }),
      );
      const res = await post({ ...PREMIUM, interval: 'year' });
      expect(res.status).toBe(502);
      expect(create).not.toHaveBeenCalled();
    });

    it('sells nothing after a payment we have not recorded yet', async () => {
      recent(session({ status: 'complete', subscription: 'sub_1' }));
      m(stripe.subscriptions.retrieve).mockResolvedValue({ status: 'active' });
      const res = await post(PREMIUM);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('payment_received');
      expect(create).not.toHaveBeenCalled();
    });

    it('sells again when that subscription is over', async () => {
      recent(session({ status: 'complete', subscription: 'sub_1' }));
      m(stripe.subscriptions.retrieve).mockResolvedValue({
        status: 'canceled',
      });
      expect((await (await post(PREMIUM)).json()).checkoutUrl).toBe(
        'https://checkout.stripe.test/x',
      );
    });

    it('a link for the account and one for a site close each other', async () => {
      const metadata = { platform: 'flowershow', userId: 'u1', offer: 'x' };
      recent(session({ metadata }));
      await post({ plan: 'unlimited', interval: 'month' });
      expect(expire).toHaveBeenLastCalledWith('cs_old');

      recent(session({ id: 'cs_acc', client_reference_id: 'u1', metadata }));
      await post(PREMIUM);
      expect(expire).toHaveBeenLastCalledWith('cs_acc');

      // Links for two different sites can both be paid.
      expire.mockClear();
      recent(session({ client_reference_id: 's2', metadata }));
      await post(PREMIUM);
      expect(expire).not.toHaveBeenCalled();
    });

    it('sells an account plan right after Premium for a site', async () => {
      recent(
        session({
          status: 'complete',
          subscription: 'sub_1',
          metadata: { platform: 'flowershow', userId: 'u1' },
        }),
      );
      m(stripe.subscriptions.retrieve).mockResolvedValue({ status: 'active' });
      const res = await post({ plan: 'unlimited', interval: 'month' });
      expect(res.status).toBe(200);
    });

    it('makes one link at a time per user', async () => {
      m(prisma.$queryRaw).mockResolvedValue([{ locked: false }]);
      const res = await post(PREMIUM);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('checkout_busy');
      expect(stripe.checkout.sessions.list).not.toHaveBeenCalled();
    });

    it("leaves other buyers' and products' sessions alone", async () => {
      recent(
        session({ client_reference_id: 's2' }),
        session({ metadata: { offer: offer('month') } }),
      );
      await post({ ...PREMIUM, interval: 'year' });
      expect(expire).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('sends one key for requests at the same moment', async () => {
      const key = () => create.mock.lastCall![1].idempotencyKey;
      await post(PREMIUM);
      const first = key();
      await post(PREMIUM);
      expect(key()).toBe(first);
      vi.setSystemTime(new Date('2027-01-01T10:11:00Z'));
      await post(PREMIUM);
      expect(key()).not.toBe(first);
    });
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

  it('never sells a plan for a pull request preview', async () => {
    m(prisma.site.findUnique).mockResolvedValue(site({ previewPrNumber: 4 }));
    expect((await post(PREMIUM)).status).toBe(404);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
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

  const sub = (over: Record<string, unknown> = {}) => ({
    status: 'active',
    cancelAtPeriodEnd: false,
    currentPeriodEnd: new Date('2027-03-01T00:00:00Z'),
    ...over,
  });

  it.each(['unpaid', 'incomplete', 'past_due'])(
    'sends an owner whose payment is %s to billing',
    async (status) => {
      // The site stays Premium while Stripe retries the payment.
      m(prisma.site.findUnique).mockResolvedValue(
        site({
          plan: 'PREMIUM',
          planSource: 'SITE',
          subscription: sub({ status }),
        }),
      );
      const res = await post(PREMIUM);
      expect(res.status).toBe(409);
      expect((await res.json()).billingUrl).toContain('/site/s1/settings');

      m(prisma.accountSubscription.findUnique).mockResolvedValue({
        plan: 'UNLIMITED',
        ...sub({ status }),
      });
      expect(
        (await post({ plan: 'unlimited', interval: 'month' })).status,
      ).toBe(409);
      expect(create).not.toHaveBeenCalled();
    },
  );

  it('says when a cancelled plan ends', async () => {
    m(prisma.site.findUnique).mockResolvedValue(
      site({
        plan: 'PREMIUM',
        planSource: 'SITE',
        subscription: sub({ cancelAtPeriodEnd: true }),
      }),
    );
    expect(await (await post(PREMIUM)).json()).toMatchObject({
      alreadyPremium: true,
      endsAt: '2027-03-01T00:00:00.000Z',
    });
  });

  it('reports Stripe being down as 502', async () => {
    create.mockRejectedValue(
      Object.assign(new Error('x'), { type: 'StripeConnectionError' }),
    );
    const res = await post(PREMIUM);
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe('payment_unavailable');
  });
});
