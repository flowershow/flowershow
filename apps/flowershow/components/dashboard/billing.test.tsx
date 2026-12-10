import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLANS } from '@/lib/stripe-plans';
import Billing from './billing';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

const capture = vi.fn();
vi.mock('posthog-js', () => ({
  default: { capture: (...args: unknown[]) => capture(...args) },
}));

const checkoutMutate = vi.fn();
vi.mock('@/trpc/react', () => ({
  api: {
    stripe: {
      createCheckoutSession: {
        useMutation: () => ({ mutate: checkoutMutate }),
      },
      getBillingPortal: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

// Arbitrary test numbers; never asserted as product prices.
const bundleInfo = {
  activeSiteCount: 1,
  prices: {
    month: { amount: 111, currency: 'USD' },
    year: { amount: 96, currency: 'USD' },
  },
  priceIds: { month: 'price_code_month', year: 'price_code_year' },
  tiers: [{ id: 'tier_a', minExistingSites: 1, percentOff: 10 }],
  nextSiteDiscountPercent: 10,
};

const base = {
  siteId: 'site-1',
  subscription: null,
  plans: PLANS,
  bundleInfo,
  sitePlan: 'FREE',
  planSource: null,
  accountPlansEnabled: false,
  accountPlan: null,
} as const;

afterEach(() => {
  cleanup();
  capture.mockClear();
  checkoutMutate.mockClear();
});

describe('Billing (site settings)', () => {
  it.each([
    ['ULTRA', 'Ultra'],
    ['UNLIMITED', 'Unlimited'],
  ] as const)(
    'ACCOUNT site shows Premium through your %s plan with no buttons',
    (accountPlan, label) => {
      render(
        <Billing
          {...base}
          accountPlansEnabled
          planSource="ACCOUNT"
          accountPlan={accountPlan}
        />,
      );
      expect(
        screen.getByText(`Premium through your ${label} plan`),
      ).toBeTruthy();
      expect(
        screen
          .getByRole('link', { name: /account billing/i })
          .getAttribute('href'),
      ).toBe('/settings/billing');
      expect(screen.queryByRole('button')).toBeNull();
      expect(capture).not.toHaveBeenCalled();
    },
  );

  it('MANUAL site shows granted by Flowershow with no buttons', () => {
    render(
      <Billing
        {...base}
        accountPlansEnabled
        sitePlan="PREMIUM"
        planSource="MANUAL"
      />,
    );
    expect(screen.getByText('Premium (granted by Flowershow)')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it('PREMIUM with a null source is treated as manual', () => {
    render(
      <Billing
        {...base}
        accountPlansEnabled
        sitePlan="PREMIUM"
        planSource={null}
      />,
    );
    expect(screen.getByText('Premium (granted by Flowershow)')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('with the flag on shows the yearly price per month by default', () => {
    render(<Billing {...base} accountPlansEnabled />);
    expect(
      screen
        .getByRole('radio', { name: 'Yearly' })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByText('$8/mo')).toBeTruthy();
    expect(screen.getByText('billed $96 yearly')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
    expect(screen.getByText('$111/mo')).toBeTruthy();
    expect(screen.queryByText(/yearly$/)).toBeNull();
  });

  it('with the flag on checks out with the price id from the server', () => {
    render(<Billing {...base} accountPlansEnabled />);
    fireEvent.click(screen.getByRole('button', { name: 'Upgrade to Premium' }));
    expect(checkoutMutate).toHaveBeenCalledWith({
      siteId: 'site-1',
      priceId: 'price_code_year',
    });
  });

  it('FREE site with the flag on keeps per-site upgrade, points to Unlimited, no ladder', () => {
    render(<Billing {...base} accountPlansEnabled />);
    expect(
      screen.getByRole('button', { name: 'Upgrade to Premium' }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: /Unlimited puts all your sites on Premium/ })
        .getAttribute('href'),
    ).toBe('/settings/billing');
    expect(screen.queryByText(/Pro covers/)).toBeNull();
    expect(screen.queryByText('Save more with every site')).toBeNull();
    expect(screen.queryByText(/bundle discount/i)).toBeNull();
    expect(capture).not.toHaveBeenCalledWith(
      'bundle_ladder_shown',
      expect.anything(),
    );
  });

  it('with the flag off renders the ladder and captures bundle_ladder_shown as today', () => {
    render(<Billing {...base} />);
    expect(screen.getByText('Save more with every site')).toBeTruthy();
    expect(screen.queryByText(/Have several sites/)).toBeNull();
    expect(screen.getByText('$111')).toBeTruthy();
    expect(capture).toHaveBeenCalledWith('bundle_ladder_shown', {
      siteId: 'site-1',
      activeSiteCount: 1,
      nextSiteDiscountPercent: 10,
    });
  });

  it('with the flag off an active subscription still shows Manage Subscription', () => {
    render(
      <Billing
        {...base}
        planSource="SITE"
        subscription={{
          status: 'active',
          interval: 'month',
          discountPercent: 0,
        }}
      />,
    );
    expect(screen.getByText('Premium')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Manage Subscription' }),
    ).toBeTruthy();
  });

  it("shows the subscriber's own price, not today's Premium price", () => {
    render(
      <Billing
        {...base}
        planSource="SITE"
        subscription={{
          status: 'active',
          interval: 'year',
          discountPercent: 0,
          ownPrice: { amount: 77, currency: 'USD' },
        }}
      />,
    );
    expect(screen.getByText('$77')).toBeTruthy();
    expect(screen.queryByText('$96')).toBeNull();
  });
});
