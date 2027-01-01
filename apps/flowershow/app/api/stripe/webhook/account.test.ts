import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mocks must be declared before the imports they affect (vi.mock is hoisted).

vi.mock('next/headers', () => ({
  headers: () => ({ get: () => 'test-signature' }),
}));

// Hermetic copies of the ownership helpers: loading the real lib/stripe
// validates env and constructs a Stripe client.
vi.mock('@/lib/stripe', async () => {
  const { accountPlanForPriceId } = await vi.importActual<
    typeof import('@/lib/account-plans')
  >('@/lib/account-plans');
  const isAccountPrice = (id?: string) =>
    !!id && accountPlanForPriceId(id) !== null;
  return {
    FLOWERSHOW_PLATFORM: 'flowershow',
    stripe: {
      webhooks: { constructEvent: vi.fn() },
      subscriptions: { retrieve: vi.fn(), update: vi.fn() },
    },
    isFlowershowSubscription: (sub: any) =>
      sub?.metadata?.platform === 'flowershow' ||
      (sub?.items?.data ?? []).some((i: any) => isAccountPrice(i?.price?.id)),
    getSubscriptionKind: (sub: any) =>
      sub?.metadata?.kind === 'account' ||
      (sub?.items?.data ?? []).some((i: any) => isAccountPrice(i?.price?.id))
        ? 'account'
        : 'site',
  };
});

vi.mock('@/server/db', async () => {
  const { createFakeBillingDb } = await import('./__tests__/fake-billing-db');
  return { default: createFakeBillingDb() };
});

vi.mock('@/lib/account-billing', () => ({
  consolidateSiteSubscriptions: vi
    .fn()
    .mockResolvedValue({ consolidated: [], creditedCents: 0 }),
}));

vi.mock('@/lib/storage-limits', () => ({
  getSiteStorageBytes: vi.fn().mockResolvedValue(0),
}));

vi.mock('@/lib/email', () => ({
  sendEmail: vi.fn().mockResolvedValue({ data: { id: 'e' }, error: null }),
}));

vi.mock('@/lib/transactional-email', () => ({
  sendTransactionalEmail: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/domains', () => ({
  removeDomainAndVariantFromVercelProject: vi.fn().mockResolvedValue(undefined),
}));

const posthogCapture = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: posthogCapture,
    captureException: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@/lib/otel-logger', () => ({
  log: vi.fn(),
  flushLogs: vi.fn().mockResolvedValue(undefined),
  SeverityNumber: { INFO: 9, WARN: 13, ERROR: 17 },
}));

import { consolidateSiteSubscriptions } from '@/lib/account-billing';
import { ACCOUNT_PRICE_IDS } from '@/lib/account-plans';
import { sendEmail } from '@/lib/email';
import { log, SeverityNumber } from '@/lib/otel-logger';
import { stripe } from '@/lib/stripe';
import { sendTransactionalEmail } from '@/lib/transactional-email';
import prisma from '@/server/db';
import type { FakeBillingDb } from './__tests__/fake-billing-db';
import { handleAccountEvent } from './account';
import { POST } from './route';

const db = prisma as unknown as FakeBillingDb;

const UNLIMITED_PRICE = 'price_unlimited_month_test';
const ULTRA_PRICE = 'price_ultra_month_test';

function fixture(name: string): any {
  return JSON.parse(
    readFileSync(path.join(__dirname, '__fixtures__', `${name}.json`), 'utf8'),
  );
}

// The live subscription stripe.subscriptions.retrieve returns.
function mockRetrieve(overrides: Record<string, unknown> = {}) {
  vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
    ...fixture('account-subscription-created').data.object,
    status: 'active',
    ...overrides,
  });
}

function withPrice(id: string) {
  return {
    items: { data: [{ price: { id, recurring: { interval: 'month' } } }] },
  };
}

function fire(event: any) {
  vi.mocked(stripe.webhooks.constructEvent).mockReturnValue(event);
  return POST(
    new Request('http://localhost/api/stripe/webhook', {
      method: 'POST',
      body: 'raw-body',
    }),
  );
}

const USER = {
  id: 'user-1',
  email: 'ada@example.com',
  name: 'Ada',
  stripeCustomerId: 'cus_acct_1' as string | null,
};

function site(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    userId: USER.id,
    isTemporary: false,
    plan: 'FREE',
    planSource: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    customDomain: null,
    storageAllowanceBytes: null,
    privacyMode: 'PUBLIC',
    publishes: [],
    ...overrides,
  };
}

const accountSite = (id: string, overrides: Record<string, unknown> = {}) =>
  site(id, { plan: 'PREMIUM', planSource: 'ACCOUNT', ...overrides });

function accountRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'acct-1',
    userId: USER.id,
    stripeCustomerId: 'cus_acct_1',
    stripeSubscriptionId: 'sub_acct_1',
    stripePriceId: UNLIMITED_PRICE,
    plan: 'UNLIMITED',
    interval: 'month',
    status: 'active',
    currentPeriodStart: new Date('2030-01-01T00:00:00Z'),
    currentPeriodEnd: new Date('2030-02-01T00:00:00Z'),
    cancelAtPeriodEnd: false,
    ...overrides,
  };
}

const sitesOf = (): Record<string, any> =>
  Object.fromEntries(db.snapshot().sites.map((s) => [s.id, s]));
const accountOf = () => db.snapshot().accountSubscriptions[0];

const shippedIds = structuredClone(ACCOUNT_PRICE_IDS.test);

beforeEach(() => {
  vi.clearAllMocks();
  ACCOUNT_PRICE_IDS.test.UNLIMITED.month = UNLIMITED_PRICE;
  ACCOUNT_PRICE_IDS.test.ULTRA.month = ULTRA_PRICE;
  db.seed({ users: [{ ...USER }] });
  mockRetrieve();
});

afterEach(() => {
  Object.assign(ACCOUNT_PRICE_IDS.test, structuredClone(shippedIds));
});

describe('account subscription webhooks', () => {
  it('records a purchase once, from the checkout, with where it started', async () => {
    db.seed({ users: [{ ...USER }], sites: [site('a'), site('b')] });
    const event = fixture('account-checkout-completed');
    event.data.object.metadata.source = 'billing_settings';
    event.created = 1893456000;

    await fire(event);
    await fire(fixture('account-subscription-created'));
    await fire(event); // Stripe can send one twice; PostHog keeps one per uuid.

    const bought = posthogCapture.mock.calls
      .map(([call]) => call)
      .filter((call) => call.event === 'plan_bought');
    expect(bought).toHaveLength(2);
    expect(bought[1]).toMatchObject({
      uuid: bought[0].uuid,
      timestamp: bought[0].timestamp,
    });
    expect(bought[0]).toEqual({
      uuid: expect.stringMatching(
        /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
      ),
      timestamp: new Date('2030-01-01T00:00:00Z'),
      distinctId: USER.id,
      event: 'plan_bought',
      properties: {
        source: 'billing_settings',
        plan: 'UNLIMITED',
        interval: 'month',
        site_count: 2,
      },
    });
  });

  it('checkout completed creates the account subscription and covers sites', async () => {
    db.seed({
      users: [{ ...USER }],
      sites: [site('a'), site('b'), site('c')],
    });

    const res = await fire(fixture('account-checkout-completed'));

    expect(res.status).toBe(200);
    expect(accountOf()).toMatchObject({
      userId: USER.id,
      stripeCustomerId: 'cus_acct_1',
      stripeSubscriptionId: 'sub_acct_1',
      stripePriceId: UNLIMITED_PRICE,
      plan: 'UNLIMITED',
      interval: 'month',
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodStart: new Date(1893456000 * 1000),
      currentPeriodEnd: new Date(1896134400 * 1000),
    });
    for (const s of Object.values(sitesOf())) {
      expect(s).toMatchObject({ plan: 'PREMIUM', planSource: 'ACCOUNT' });
    }
    expect(consolidateSiteSubscriptions).toHaveBeenCalledWith({
      userId: USER.id,
      stripeCustomerId: 'cus_acct_1',
      stripeSubscriptionId: 'sub_acct_1',
    });
  });

  it('replaying checkout completed is a no-op', async () => {
    db.seed({
      users: [{ ...USER }],
      sites: [site('a'), site('b'), site('c')],
    });
    const event = fixture('account-checkout-completed');

    await fire(event);
    const afterFirst = db.snapshot();
    db.site.updateMany.mockClear();

    const res = await fire(event);

    expect(res.status).toBe(200);
    expect(db.snapshot()).toEqual(afterFirst);
    expect(db.site.updateMany).not.toHaveBeenCalled();
  });

  it('deleted before completed converges', async () => {
    db.seed({
      users: [{ ...USER }],
      sites: [site('a'), site('b'), site('c')],
    });
    mockRetrieve({ status: 'canceled' });

    await fire(fixture('account-subscription-deleted'));
    await fire(fixture('account-checkout-completed'));

    expect(accountOf()).toMatchObject({ status: 'canceled' });
    for (const s of Object.values(sitesOf())) {
      expect(s).toMatchObject({ plan: 'FREE', planSource: null });
    }
    expect(consolidateSiteSubscriptions).not.toHaveBeenCalled();
  });

  it('cancel scheduled records the flag and sends nothing', async () => {
    db.seed({
      users: [{ ...USER }],
      accountSubscriptions: [accountRow()],
      sites: [accountSite('a'), accountSite('b')],
    });
    mockRetrieve({ cancel_at_period_end: true });

    await fire(fixture('account-subscription-updated-cancel-scheduled'));

    expect(accountOf()).toMatchObject({ cancelAtPeriodEnd: true });
    expect(sitesOf().a).toMatchObject({ plan: 'PREMIUM' });
    expect(sitesOf().b).toMatchObject({ plan: 'PREMIUM' });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
    expect(posthogCapture).toHaveBeenCalledTimes(1);
    expect(posthogCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: USER.id,
        event: 'account_plan_cancel_scheduled',
      }),
    );

    // A later update while still scheduled does not capture again.
    await fire(fixture('account-subscription-updated-cancel-scheduled'));
    expect(posthogCapture).toHaveBeenCalledTimes(1);
  });

  it('deleted downgrades ACCOUNT sites only', async () => {
    db.seed({
      users: [{ ...USER }],
      accountSubscriptions: [accountRow()],
      subscriptions: [
        { siteId: 'site-sub', status: 'active', stripeSubscriptionId: 'sub_s' },
      ],
      sites: [
        site('manual', { plan: 'PREMIUM', planSource: 'MANUAL' }),
        site('site-sub', { plan: 'PREMIUM', planSource: 'SITE' }),
        accountSite('covered', {
          customDomain: 'blog.example.com',
          privacyMode: 'PASSWORD',
        }),
      ],
    });
    mockRetrieve({ status: 'canceled' });

    await fire(fixture('account-subscription-deleted'));

    expect(accountOf()).toMatchObject({ status: 'canceled' });
    const sites = sitesOf();
    expect(sites.manual).toMatchObject({
      plan: 'PREMIUM',
      planSource: 'MANUAL',
    });
    expect(sites['site-sub']).toMatchObject({
      plan: 'PREMIUM',
      planSource: 'SITE',
    });
    expect(sites.covered).toMatchObject({
      plan: 'FREE',
      planSource: null,
      customDomain: null,
      privacyMode: 'PASSWORD',
    });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('plan change Unlimited to Ultra keeps every site Premium', async () => {
    db.seed({
      users: [{ ...USER }],
      accountSubscriptions: [accountRow()],
      sites: Array.from({ length: 8 }, (_, i) => accountSite(`site-${i}`)),
    });
    mockRetrieve(withPrice(ULTRA_PRICE));
    db.site.updateMany.mockClear();

    await fire(fixture('account-subscription-updated-plan-change'));

    expect(accountOf()).toMatchObject({
      plan: 'ULTRA',
      stripePriceId: ULTRA_PRICE,
    });
    for (const s of Object.values(sitesOf())) {
      expect(s).toMatchObject({ plan: 'PREMIUM', planSource: 'ACCOUNT' });
    }
    expect(db.site.updateMany).not.toHaveBeenCalled();
  });

  it('Ultra covers every site, keeping per-site and manual sites as they are', async () => {
    db.seed({
      users: [{ ...USER }],
      subscriptions: [
        { siteId: 'site-sub', status: 'active', stripeSubscriptionId: 'sub_s' },
      ],
      sites: [
        ...Array.from({ length: 7 }, (_, i) => site(`site-${i}`)),
        site('site-sub', { plan: 'PREMIUM', planSource: 'SITE' }),
        site('manual', { plan: 'PREMIUM', planSource: 'MANUAL' }),
      ],
    });
    mockRetrieve(withPrice(ULTRA_PRICE));

    await fire(fixture('account-checkout-completed'));

    expect(accountOf()).toMatchObject({ plan: 'ULTRA', status: 'active' });
    const sites = sitesOf();
    for (let i = 0; i < 7; i++) {
      expect(sites[`site-${i}`]).toMatchObject({
        plan: 'PREMIUM',
        planSource: 'ACCOUNT',
      });
    }
    // Consolidation (mocked here) moves the per-site subscription over.
    expect(sites['site-sub']).toMatchObject({ planSource: 'SITE' });
    expect(sites.manual).toMatchObject({ planSource: 'MANUAL' });
    expect(consolidateSiteSubscriptions).toHaveBeenCalledTimes(1);
  });

  it('stale event for an old subscription is ignored', async () => {
    const stored = accountRow({ stripeSubscriptionId: 'sub_acct_2' });
    db.seed({
      users: [{ ...USER }],
      accountSubscriptions: [stored],
      sites: [accountSite('a')],
    });
    mockRetrieve({ status: 'canceled' });

    const res = await fire(fixture('account-subscription-deleted'));

    expect(res.status).toBe(200);
    expect(accountOf()).toEqual(stored);
    expect(sitesOf().a).toMatchObject({ plan: 'PREMIUM' });
    expect(log).not.toHaveBeenCalledWith(
      expect.anything(),
      SeverityNumber.ERROR,
      expect.anything(),
    );
  });

  it('created incomplete then expired never consolidates or covers', async () => {
    const sites = [site('a'), site('b')];
    db.seed({ users: [{ ...USER }], sites });
    const before = db.snapshot().sites;

    mockRetrieve({ status: 'incomplete' });
    await fire(fixture('account-subscription-created'));
    expect(accountOf()).toMatchObject({ status: 'incomplete' });

    mockRetrieve({ status: 'incomplete_expired' });
    await fire(fixture('account-subscription-created'));

    expect(accountOf()).toMatchObject({ status: 'incomplete_expired' });
    expect(db.snapshot().sites).toEqual(before);
    expect(consolidateSiteSubscriptions).not.toHaveBeenCalled();
  });

  it('first activation after incomplete covers every site', async () => {
    db.seed({
      users: [{ ...USER }],
      sites: [site('a'), site('b')],
    });
    mockRetrieve({ status: 'incomplete', ...withPrice(ULTRA_PRICE) });
    await fire(fixture('account-subscription-created'));
    expect(sitesOf().a).toMatchObject({ plan: 'FREE' });

    mockRetrieve({ status: 'active', ...withPrice(ULTRA_PRICE) });
    await fire(fixture('account-checkout-completed'));

    expect(sitesOf().a).toMatchObject({
      plan: 'PREMIUM',
      planSource: 'ACCOUNT',
    });
    expect(sitesOf().b).toMatchObject({
      plan: 'PREMIUM',
      planSource: 'ACCOUNT',
    });
    expect(consolidateSiteSubscriptions).toHaveBeenCalledTimes(1);
  });

  it('a reconcile that failed partway covers every site on retry', async () => {
    db.seed({
      users: [{ ...USER }],
      sites: Array.from({ length: 7 }, (_, i) => site(`site-${i}`)),
    });
    mockRetrieve(withPrice(ULTRA_PRICE));
    const event = fixture('account-checkout-completed');
    const write = db.site.updateMany.getMockImplementation()!;
    db.site.updateMany
      .mockImplementationOnce(write)
      .mockImplementationOnce(async () => {
        throw new Error('db blip');
      });

    const failed = await fire(event);
    expect(failed.status).toBe(500);
    expect(accountOf()).toMatchObject({ plan: 'ULTRA', status: 'active' });

    const retried = await fire(event);

    expect(retried.status).toBe(200);
    for (const s of Object.values(sitesOf())) {
      expect(s).toMatchObject({ plan: 'PREMIUM', planSource: 'ACCOUNT' });
    }
    // Nothing is stamped on the Stripe subscription any more.
    expect(stripe.subscriptions.update).not.toHaveBeenCalled();
  });

  describe('metadata.userId that does not match the customer', () => {
    const expectRefused = (res: Response) => {
      expect(res.status).toBe(200);
      expect(db.snapshot().accountSubscriptions).toEqual([]);
      expect(db.site.updateMany).not.toHaveBeenCalled();
      expect(db.user.updateMany).not.toHaveBeenCalled();
      expect(stripe.subscriptions.update).not.toHaveBeenCalled();
      expect(consolidateSiteSubscriptions).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.any(String),
        SeverityNumber.ERROR,
        expect.objectContaining({ reason: 'customer_mismatch' }),
      );
    };

    it("refuses when the user's stored customer differs", async () => {
      db.seed({
        users: [{ ...USER, stripeCustomerId: 'cus_other' }],
        sites: [site('a')],
      });

      expectRefused(await fire(fixture('account-subscription-created')));
    });

    it('refuses when the customer belongs to another user', async () => {
      db.seed({
        users: [
          { ...USER, stripeCustomerId: null },
          { ...USER, id: 'user-2', email: 'b@example.com' },
        ],
        sites: [site('a')],
      });

      expectRefused(await fire(fixture('account-subscription-created')));
    });
  });

  it('duplicate live account subscription is not overwritten', async () => {
    const stored = accountRow({ stripeSubscriptionId: 'sub_acct_2' });
    db.seed({ users: [{ ...USER }], accountSubscriptions: [stored] });
    mockRetrieve({ id: 'sub_acct_3' });

    const event = fixture('account-subscription-created');
    event.data.object.id = 'sub_acct_3';
    const res = await fire(event);

    expect(res.status).toBe(200);
    expect(accountOf()).toEqual(stored);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('Duplicate'),
      SeverityNumber.ERROR,
      expect.objectContaining({
        stripeSubscriptionId: 'sub_acct_3',
        storedStripeSubscriptionId: 'sub_acct_2',
      }),
    );
    expect(consolidateSiteSubscriptions).not.toHaveBeenCalled();
  });

  it('missing userId falls back to the customer id', async () => {
    const metadata = { platform: 'flowershow', kind: 'account' };
    mockRetrieve({ metadata });

    const res = await fire(fixture('account-subscription-created'));

    expect(res.status).toBe(200);
    expect(accountOf()).toMatchObject({ userId: USER.id });
    expect(db.snapshot().users).toEqual([{ ...USER }]);
  });

  it('sets User.stripeCustomerId when it is null', async () => {
    db.seed({ users: [{ ...USER, stripeCustomerId: null }] });

    await fire(fixture('account-subscription-created'));

    expect(db.snapshot().users[0]!.stripeCustomerId).toBe('cus_acct_1');
  });

  it('logs and returns 200 when no user resolves', async () => {
    db.seed({ users: [] });
    mockRetrieve({ metadata: { platform: 'flowershow', kind: 'account' } });

    const res = await fire(fixture('account-subscription-created'));

    expect(res.status).toBe(200);
    expect(db.snapshot().accountSubscriptions).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.any(String),
      SeverityNumber.WARN,
      expect.objectContaining({ reason: 'user_not_found' }),
    );
  });

  it('falls back to the customer id when metadata.userId is unknown', async () => {
    mockRetrieve({
      metadata: { platform: 'flowershow', kind: 'account', userId: 'gone' },
    });

    await fire(fixture('account-subscription-created'));

    expect(accountOf()).toMatchObject({ userId: USER.id });
  });

  it('finds the account price when it is not the first item', async () => {
    mockRetrieve({
      items: {
        data: [
          { price: { id: 'price_addon', recurring: { interval: 'month' } } },
          ...withPrice(ULTRA_PRICE).items.data,
        ],
      },
    });

    const res = await fire(fixture('account-subscription-created'));

    expect(res.status).toBe(200);
    expect(accountOf()).toMatchObject({
      plan: 'ULTRA',
      stripePriceId: ULTRA_PRICE,
    });
  });

  it('unknown account price returns 500', async () => {
    mockRetrieve(withPrice('price_not_configured'));

    const res = await fire(fixture('account-subscription-created'));

    expect(res.status).toBe(500);
    expect(db.snapshot().accountSubscriptions).toEqual([]);
  });

  it('invoice.upcoming for an account subscription is a no-op', async () => {
    db.seed({
      users: [{ ...USER }],
      accountSubscriptions: [accountRow()],
    });
    const before = db.snapshot();
    const event = {
      id: 'evt_invoice',
      type: 'invoice.upcoming',
      data: { object: { subscription: 'sub_acct_1', amount_due: 1 } },
    };

    const res = await fire(event);
    await handleAccountEvent(event as any);

    expect(res.status).toBe(200);
    expect(db.snapshot()).toEqual(before);
    expect(stripe.subscriptions.retrieve).not.toHaveBeenCalled();
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });
});
