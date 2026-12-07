import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: {
    STRIPE_SECRET_KEY: 'sk_test_x',
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.test',
    NEXT_PUBLIC_STRIPE_PREMIUM_MONTHLY_PRICE_ID: 'price_monthly',
    NEXT_PUBLIC_STRIPE_PREMIUM_YEARLY_PRICE_ID: 'price_yearly',
  },
}));
vi.mock('stripe', () => ({ default: class {} }));

import { env } from '@/env.mjs';
import {
  ACCOUNT_PLAN_VISIT_ALLOWANCE,
  ACCOUNT_PRICE_IDS,
  accountBillingUrl,
  accountPlanForPriceId,
  accountPlansEnabled,
  accountPlansLiveIn,
  isCoveringAccountStatus,
  isLiveSiteStatus,
  isManualSite,
  PREMIUM_PRICE_IDS,
  premiumPriceId,
  premiumPriceIds,
  stripeMode,
} from './account-plans';
import { getSubscriptionKind } from './stripe';

// Tests overwrite the (mutable at runtime) test table with placeholder ids,
// then put the shipped ids back.
const table = ACCOUNT_PRICE_IDS.test as any;
const shipped = structuredClone(ACCOUNT_PRICE_IDS.test);
function setIds() {
  table.UNLIMITED = {
    month: 'price_unlimited_month_test',
    year: 'price_unlimited_year_test',
  };
  table.ULTRA = {
    month: 'price_ultra_month_test',
    year: 'price_ultra_year_test',
  };
}
function clearIds() {
  table.UNLIMITED = { month: null, year: null };
  table.ULTRA = { month: null, year: null };
}
function restoreIds() {
  Object.assign(table, structuredClone(shipped));
}

describe('account plans', () => {
  beforeEach(setIds);
  afterEach(restoreIds);

  it('visit allowance: Ultra well above Unlimited', () => {
    expect(ACCOUNT_PLAN_VISIT_ALLOWANCE.UNLIMITED).toBe(250_000);
    expect(ACCOUNT_PLAN_VISIT_ALLOWANCE.ULTRA).toBe(1_000_000);
  });

  it('maps price ids to plan and interval', () => {
    expect(accountPlanForPriceId('price_unlimited_year_test')).toEqual({
      plan: 'UNLIMITED',
      interval: 'year',
    });
    expect(accountPlanForPriceId('price_ultra_month_test')).toEqual({
      plan: 'ULTRA',
      interval: 'month',
    });
    expect(accountPlanForPriceId('price_monthly')).toBeNull();
  });

  it('is disabled while the live flag is false, even with all ids set', () => {
    expect(accountPlansEnabled(false)).toBe(false);
  });

  it('is live only under local next dev, never on Vercel or in production', () => {
    expect(accountPlansLiveIn({ nodeEnv: 'development' })).toBe(true);
    expect(accountPlansLiveIn({ nodeEnv: 'development', vercel: '1' })).toBe(
      false,
    );
    expect(accountPlansLiveIn({ nodeEnv: 'production' })).toBe(false);
    expect(accountPlansLiveIn({ nodeEnv: 'production', vercel: '1' })).toBe(
      false,
    );
    expect(accountPlansLiveIn({ nodeEnv: 'test' })).toBe(false);
  });

  it('is enabled when live and all four ids are set', () => {
    expect(accountPlansEnabled(true)).toBe(true);
  });

  it('is disabled when live but one id is missing', () => {
    table.ULTRA = { month: 'price_ultra_month_test', year: null };
    expect(accountPlansEnabled(true)).toBe(false);
  });

  it('is disabled when live and all ids are null', () => {
    clearIds();
    expect(accountPlansEnabled(true)).toBe(false);
  });

  it('premiumPriceIds recognises the code ids and the legacy env ids', () => {
    expect([...premiumPriceIds()].sort()).toEqual(
      [
        PREMIUM_PRICE_IDS.test.month,
        PREMIUM_PRICE_IDS.test.year,
        'price_monthly',
        'price_yearly',
      ].sort(),
    );
  });

  it('isLiveSiteStatus', () => {
    for (const s of ['canceled', 'incomplete_expired'])
      expect(isLiveSiteStatus(s)).toBe(false);
    for (const s of [
      'active',
      'past_due',
      'trialing',
      'incomplete',
      'unpaid',
      'paused',
    ])
      expect(isLiveSiteStatus(s)).toBe(true);
  });

  it('isCoveringAccountStatus', () => {
    for (const s of ['active', 'trialing', 'past_due'])
      expect(isCoveringAccountStatus(s)).toBe(true);
    for (const s of [
      'canceled',
      'incomplete',
      'incomplete_expired',
      'unpaid',
      'paused',
    ])
      expect(isCoveringAccountStatus(s)).toBe(false);
  });

  it('getSubscriptionKind', () => {
    expect(getSubscriptionKind({ metadata: { kind: 'account' } })).toBe(
      'account',
    );
    expect(
      getSubscriptionKind({
        metadata: {},
        items: { data: [{ price: { id: 'price_ultra_month_test' } }] },
      }),
    ).toBe('account');
    expect(
      getSubscriptionKind({
        metadata: {},
        items: { data: [{ price: { id: 'price_monthly' } }] },
      }),
    ).toBe('site');
  });
});

describe('getSubscriptionKind with siteId metadata', () => {
  beforeEach(setIds);
  afterEach(restoreIds);
  const accountPriced = {
    items: { data: [{ price: { id: 'price_ultra_month_test' } }] },
  };

  it('siteId means per-site, whatever the price', () => {
    expect(
      getSubscriptionKind({ metadata: { siteId: 's1' }, ...accountPriced }),
    ).toBe('site');
  });

  it("kind: 'account' still wins over siteId", () => {
    expect(
      getSubscriptionKind({
        metadata: { kind: 'account', siteId: 's1' },
        ...accountPriced,
      }),
    ).toBe('account');
  });
});

describe('isManualSite', () => {
  it('requires PREMIUM', () => {
    expect(isManualSite({ plan: 'PREMIUM', planSource: 'MANUAL' })).toBe(true);
    expect(isManualSite({ plan: 'PREMIUM', planSource: null })).toBe(true);
    expect(isManualSite({ plan: 'FREE', planSource: 'MANUAL' })).toBe(false);
    expect(isManualSite({ plan: 'FREE', planSource: null })).toBe(false);
    expect(isManualSite({ plan: 'PREMIUM', planSource: 'SITE' })).toBe(false);
  });
});

describe('stripeMode', () => {
  afterEach(() => {
    (env as any).STRIPE_SECRET_KEY = 'sk_test_x';
  });

  it.each([
    ['sk_live_x', 'live'],
    ['rk_live_x', 'live'],
    ['sk_test_x', 'test'],
    ['rk_test_x', 'test'],
  ])('%s is %s', (key, mode) => {
    (env as any).STRIPE_SECRET_KEY = key;
    expect(stripeMode()).toBe(mode);
  });
});

describe('shipped constants', () => {
  it('has test ids for every plan and Premium, and no live ids yet', () => {
    expect(ACCOUNT_PRICE_IDS.test.UNLIMITED.year).toBe(
      'price_1Uk1WCCymwsModW3LzoVGwcm',
    );
    expect(ACCOUNT_PRICE_IDS.test.ULTRA.month).toBe(
      'price_1Uk1WDCymwsModW3c6LnJAR4',
    );
    expect(PREMIUM_PRICE_IDS.test.month).toBe('price_1Uk1WACymwsModW3K1btidTR');
    expect(ACCOUNT_PRICE_IDS.live.ULTRA).toEqual({ month: null, year: null });
    expect(PREMIUM_PRICE_IDS.live).toEqual({ month: null, year: null });
  });
});

describe('premiumPriceId', () => {
  afterEach(() => {
    (env as any).STRIPE_SECRET_KEY = 'sk_test_x';
  });

  it('uses the code id in test mode once account plans are live', () => {
    expect(premiumPriceId('month', true)).toBe(PREMIUM_PRICE_IDS.test.month);
    expect(premiumPriceId('year', true)).toBe(PREMIUM_PRICE_IDS.test.year);
  });

  it('keeps the env ids while account plans are dark', () => {
    expect(premiumPriceId('month', false)).toBe('price_monthly');
    expect(premiumPriceId('year', false)).toBe('price_yearly');
  });

  it('falls back to the env ids while the live code ids are null', () => {
    (env as any).STRIPE_SECRET_KEY = 'sk_live_x';
    expect(premiumPriceId('month', true)).toBe('price_monthly');
    expect(premiumPriceId('year', true)).toBe('price_yearly');
    expect([...premiumPriceIds()].sort()).toEqual([
      'price_monthly',
      'price_yearly',
    ]);
  });
});

describe('accountBillingUrl', () => {
  it('points at the account billing page on the cloud domain', () => {
    expect(accountBillingUrl()).toBe('https://cloud.test/settings/billing');
  });
});
