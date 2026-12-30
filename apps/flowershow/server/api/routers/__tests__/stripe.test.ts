import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks (must come before imports that depend on them) ──────────

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));

vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/lib/stripe', () => ({
  FLOWERSHOW_PLATFORM: 'flowershow',
  stripe: {
    subscriptions: { cancel: vi.fn(), retrieve: vi.fn() },
    billingPortal: { sessions: { create: vi.fn() } },
    checkout: { sessions: { create: vi.fn() } },
    customers: { create: vi.fn() },
  },
}));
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

// Email delivery is exercised end-to-end in the webhook idempotency tests; here
// we assert the mutation delegates to the transactional-email seam correctly.
vi.mock('@/lib/transactional-email', () => ({
  sendTransactionalEmail: vi.fn().mockResolvedValue({ sent: true }),
}));

import { stripe } from '@/lib/stripe';
import { appRouter } from '@/server/api/root';

const sharedSite = {
  id: 'site-1',
  userId: 'owner-1',
  plan: 'PREMIUM',
  members: [{ userId: 'admin-1', role: 'ADMIN' }],
  user: { id: 'owner-1', email: 'o@x.org' },
  subscription: {
    stripeSubscriptionId: 'sub_1',
    stripeCustomerId: 'cus_1',
    status: 'active',
  },
};
const db = {
  site: { findUnique: vi.fn().mockResolvedValue(sharedSite) },
  subscription: { count: vi.fn() },
};
const admin = appRouter.createCaller({
  session: { user: { id: 'admin-1' }, expires: '' } as any,
  db: db as any,
  headers: new Headers(),
  siteViewerCache: new Map(),
});

beforeEach(() => vi.clearAllMocks());

describe('stripe router: admins are denied billing', () => {
  it.each([
    [
      'cancelSubscription',
      () => admin.stripe.cancelSubscription({ siteId: 'site-1' }),
    ],
    [
      'createCheckoutSession',
      () =>
        admin.stripe.createCheckoutSession({
          siteId: 'site-1',
          priceId: 'price_1',
        }),
    ],
    [
      'getBillingPortal',
      () => admin.stripe.getBillingPortal({ siteId: 'site-1' }),
    ],
    [
      'getSiteSubscription',
      () => admin.stripe.getSiteSubscription({ siteId: 'site-1' }),
    ],
  ])('admin is denied stripe.%s', async (_name, run) => {
    await expect(run()).rejects.toThrow('Not authorized');
    expect(stripe.subscriptions.cancel).not.toHaveBeenCalled();
    expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });
});

describe('stripe.getSiteBillingStatus', () => {
  it('getSiteBillingStatus is FORBIDDEN for an editor and null for an admin', async () => {
    const asEditor = appRouter.createCaller({
      session: { user: { id: 'editor-2' }, expires: '' } as any,
      db: {
        site: {
          findUnique: vi.fn().mockResolvedValue({
            ...sharedSite,
            members: [{ userId: 'editor-2', role: 'EDITOR' }],
          }),
        },
      } as any,
      headers: new Headers(),
      siteViewerCache: new Map(),
    });
    await expect(
      asEditor.stripe.getSiteBillingStatus({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // An admin is allowed in, but billing stays owner-only.
    await expect(
      admin.stripe.getSiteBillingStatus({ siteId: 'site-1' }),
    ).resolves.toBeNull();
  });
});

describe('stripe.getSiteSubscription: Premium we gave for free', () => {
  it.each([
    ['in the period we gave', {}, true],
    ['after its first renewal', { current_period_start: 200 }, false],
    ['bought, not given', { metadata: {} }, false],
  ])('%s', async (name, over, granted) => {
    // The Stripe read is cached by subscription id: one id per case.
    const site = {
      ...sharedSite,
      subscription: {
        ...sharedSite.subscription,
        stripeSubscriptionId: `sub ${name}`,
      },
    };
    const owner = appRouter.createCaller({
      session: { user: { id: 'owner-1' }, expires: '' } as any,
      db: { site: { findUnique: vi.fn().mockResolvedValue(site) } } as any,
      headers: new Headers(),
      siteViewerCache: new Map(),
    });
    vi.mocked(stripe.subscriptions.retrieve).mockResolvedValue({
      metadata: { grant: 'why-cancelled' },
      start_date: 100,
      current_period_start: 100,
      ...over,
    } as never);

    const result = await owner.stripe.getSiteSubscription({ siteId: 'site-1' });

    expect(result?.granted).toBe(granted);
  });
});
