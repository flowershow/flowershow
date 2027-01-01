import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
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
const accountCheckoutMutate = vi.fn();
vi.mock('@/trpc/react', () => ({
  api: {
    stripe: {
      createCheckoutSession: {
        useMutation: () => ({ mutate: checkoutMutate }),
      },
      createAccountCheckoutSession: {
        useMutation: () => ({ mutate: accountCheckoutMutate }),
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
  siteCount: 1,
  payableSiteCount: 1,
  unlimitedPrices: {
    month: { amount: 222, currency: 'USD' },
    year: { amount: 288, currency: 'USD' },
  },
};

const base = {
  siteId: 'site-1',
  siteName: 'notes',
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
  accountCheckoutMutate.mockClear();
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

  describe('a Free site with account plans on', () => {
    const card = (name: string) => within(screen.getByRole('region', { name }));
    const highlighted = () =>
      screen
        .getAllByRole('region')
        .filter((el) => el.dataset.highlighted === 'true')
        .map((el) => el.getAttribute('aria-label'));
    const withSites = (siteCount: number, payableSiteCount = siteCount) => ({
      ...base,
      accountPlansEnabled: true,
      bundleInfo: { ...bundleInfo, siteCount, payableSiteCount },
    });

    it('shows both plans with their own prices, yearly first', () => {
      render(<Billing {...withSites(1)} />);
      expect(card('Premium').getByText('This site, notes')).toBeTruthy();
      expect(card('Premium').getByText('$8/mo')).toBeTruthy();
      expect(screen.queryByText(/^billed/)).toBeNull();
      expect(card('Unlimited').getByText('$24/mo')).toBeTruthy();
      expect(card('Unlimited').getByText('Every site you make')).toBeTruthy();

      fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
      expect(card('Premium').getByText('$111/mo')).toBeTruthy();
      expect(card('Unlimited').getByText('$222/mo')).toBeTruthy();
      expect(screen.queryByText('Save more with every site')).toBeNull();
      expect(capture).not.toHaveBeenCalled();
    });

    it('highlights the better deal for the number of sites', () => {
      const { rerender } = render(<Billing {...withSites(2)} />);
      expect(highlighted()).toEqual(['Premium']);

      rerender(<Billing {...withSites(3)} />);
      expect(highlighted()).toEqual(['Unlimited']);
      expect(screen.getByText(/Same price as Premium on 3 sites/)).toBeTruthy();

      rerender(<Billing {...withSites(5)} />);
      expect(highlighted()).toEqual(['Unlimited']);
      expect(
        screen.getByText('Premium on 5 sites one by one would be $40 a month.'),
      ).toBeTruthy();
    });

    it('buys Premium for this site with the price id from the server', () => {
      render(<Billing {...withSites(5)} />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Get Premium for this site' }),
      );
      expect(checkoutMutate).toHaveBeenCalledWith({
        siteId: 'site-1',
        priceId: 'price_code_year',
        source: 'billing_settings',
      });
      expect(accountCheckoutMutate).not.toHaveBeenCalled();
      expect(capture).toHaveBeenCalledWith(
        'upgrade_cta_clicked',
        expect.objectContaining({
          plan: 'PREMIUM',
          source: 'billing_settings',
        }),
      );
    });

    it('buys Unlimited for the account at the chosen interval, once', () => {
      render(<Billing {...withSites(5)} />);
      fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
      const button = screen.getByRole('button', {
        name: 'Get Unlimited for all 5 sites',
      });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(accountCheckoutMutate).toHaveBeenCalledTimes(1);
      expect(accountCheckoutMutate).toHaveBeenCalledWith({
        plan: 'UNLIMITED',
        interval: 'month',
        source: 'billing_settings',
      });
      expect(checkoutMutate).not.toHaveBeenCalled();
    });

    it('does not sell Unlimited to an account that has a plan', () => {
      render(<Billing {...withSites(5)} accountPlan="ULTRA" />);
      expect(screen.queryByRole('region', { name: 'Unlimited' })).toBeNull();
      expect(highlighted()).toEqual(['Premium']);
    });

    it('leaves sites we gave Premium to out of the sum', () => {
      render(<Billing {...withSites(5, 2)} />);
      expect(highlighted()).toEqual(['Premium']);
      expect(
        screen.getByText('All 5 of your sites, and new ones'),
      ).toBeTruthy();
    });

    it('sells nothing at a price it cannot show', () => {
      render(
        <Billing
          {...withSites(5)}
          bundleInfo={{
            ...bundleInfo,
            unlimitedPrices: { month: null, year: null },
          }}
        />,
      );
      const button = screen.getByRole('button', { name: /Get Unlimited/ });
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/can't load the price/)).toBeTruthy();
    });

    it('can buy again after Back from Stripe', () => {
      render(<Billing {...withSites(1)} />);
      const button = () =>
        screen.getByRole('button', {
          name: 'Get Premium for this site',
        }) as HTMLButtonElement;
      fireEvent.click(button());
      expect(button().disabled).toBe(true);
      fireEvent(
        window,
        Object.assign(new Event('pageshow'), { persisted: true }),
      );
      expect(button().disabled).toBe(false);
    });
  });

  it.each([
    [1, 5, /Put them all on Premium with Unlimited, \$24\/mo billed yearly/],
    [2, 2, /Unlimited covers every site, \$24\/mo billed yearly/],
  ])(
    'offers a Premium subscriber (%i of %i sites) Unlimited',
    (activeSiteCount, siteCount, name) => {
      render(
        <Billing
          {...base}
          accountPlansEnabled
          sitePlan="PREMIUM"
          planSource="SITE"
          bundleInfo={{ ...bundleInfo, activeSiteCount, siteCount }}
          subscription={{ status: 'active', interval: 'year' }}
        />,
      );
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe(
        '/settings/billing?plan=unlimited',
      );
      expect(
        screen.getByRole('button', { name: 'Manage Subscription' }),
      ).toBeTruthy();
    },
  );

  it('with the flag off renders the ladder and captures bundle_ladder_shown as today', () => {
    render(<Billing {...base} />);
    expect(screen.getByText('Save more with every site')).toBeTruthy();
    expect(screen.queryByRole('region')).toBeNull();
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

  describe('Premium we gave for free', () => {
    const granted = {
      status: 'active',
      interval: 'year',
      discountPercent: 0,
      ownPrice: { amount: 77, currency: 'USD' },
      currentPeriodEnd: new Date('2027-12-30T00:00:00Z'),
      cancelAtPeriodEnd: true,
      granted: true,
    };

    it('shows no price and no credit for unused time while it is set to end', () => {
      render(
        <Billing
          {...base}
          accountPlansEnabled
          planSource="SITE"
          subscription={granted}
        />,
      );
      expect(screen.getByText('Free, granted by Flowershow')).toBeTruthy();
      expect(screen.queryByText('$77')).toBeNull();
      expect(screen.queryByText(/billed annually/)).toBeNull();
      expect(screen.queryByText(/credited/)).toBeNull();
      expect(screen.getByText(/Your subscription will end on/)).toBeTruthy();
    });

    it('shows the price once the owner un-cancels, still with no credit for free time', () => {
      render(
        <Billing
          {...base}
          accountPlansEnabled
          planSource="SITE"
          subscription={{ ...granted, cancelAtPeriodEnd: false }}
        />,
      );
      expect(screen.getByText('$77')).toBeTruthy();
      expect(screen.queryByText('Free, granted by Flowershow')).toBeNull();
      expect(screen.queryByText(/credited/)).toBeNull();
    });

    it('is an ordinary subscription from its first renewal on', () => {
      render(
        <Billing
          {...base}
          accountPlansEnabled
          planSource="SITE"
          subscription={{ ...granted, granted: false }}
        />,
      );
      expect(screen.getByText('$77')).toBeTruthy();
      expect(screen.getByText(/credited/)).toBeTruthy();
    });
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
