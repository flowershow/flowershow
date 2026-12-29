import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountBilling, { type AccountPlanData } from './account-billing';

const refresh = vi.fn();
let searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  useSearchParams: () => searchParams,
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

const checkoutMutate = vi.fn();
const portalMutate = vi.fn();
const siteCheckoutMutate = vi.fn();
const capture = vi.fn();
vi.mock('posthog-js', () => ({
  default: { capture: (...args: unknown[]) => capture(...args) },
}));
vi.mock('@/trpc/react', () => ({
  api: {
    stripe: {
      createCheckoutSession: {
        useMutation: () => ({ mutate: siteCheckoutMutate }),
      },
      createAccountCheckoutSession: {
        useMutation: () => ({ mutate: checkoutMutate }),
      },
      getAccountBillingPortal: {
        useMutation: () => ({ mutate: portalMutate }),
      },
    },
  },
}));

// Arbitrary test numbers; never asserted as product prices.
const prices = {
  UNLIMITED: {
    month: { amount: 11, currency: 'USD' },
    year: { amount: 96, currency: 'USD' },
  },
  ULTRA: {
    month: { amount: 33, currency: 'USD' },
    year: { amount: 300, currency: 'USD' },
  },
};

const base: AccountPlanData = {
  enabled: true,
  plan: null,
  granted: false,
  interval: null,
  status: null,
  live: false,
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
  visitAllowance: { UNLIMITED: 200_000, ULTRA: 3_000_000 },
  creditBalanceCents: 0,
  prices,
  siteCount: 0,
  payableSiteCount: 0,
  premium: {
    prices: {
      month: { amount: 5, currency: 'USD' },
      year: { amount: 48, currency: 'USD' },
    },
    priceIds: { month: 'price_m', year: 'price_y' },
    sites: [],
  },
};

const site = (id: string) => ({ id, name: `name-${id}` });
const withSites = (free: string[], siteCount = free.length) => ({
  ...base,
  siteCount,
  payableSiteCount: siteCount,
  premium: { ...base.premium, sites: free.map(site) },
});

beforeEach(() => {
  searchParams = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AccountBilling without a plan', () => {
  it('shows both cards with the visit allowances from the data', () => {
    render(<AccountBilling data={base} />);
    expect(
      screen.getByText('Every site on Premium · up to 200k visits a month'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Every site on Premium · up to 3M visits a month · priority email support',
      ),
    ).toBeInTheDocument();
  });

  it('defaults to yearly and shows the per-month price with the yearly bill', () => {
    render(<AccountBilling data={base} />);
    expect(screen.getByRole('radio', { name: 'Yearly' })).toBeChecked();
    expect(screen.getByText('$8/mo')).toBeInTheDocument();
    expect(screen.getByText('billed $96 yearly')).toBeInTheDocument();
    expect(screen.getByText('$25/mo')).toBeInTheDocument();
    expect(screen.getByText('billed $300 yearly')).toBeInTheDocument();
  });

  it('shows the monthly price without a yearly line on Monthly', () => {
    render(<AccountBilling data={base} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
    expect(screen.getByText('$11/mo')).toBeInTheDocument();
    expect(screen.getByText('$33/mo')).toBeInTheDocument();
    expect(screen.queryByText(/yearly$/)).not.toBeInTheDocument();
  });

  it('starts yearly checkout for Ultra', () => {
    render(<AccountBilling data={base} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose Ultra' }));
    expect(checkoutMutate).toHaveBeenCalledWith({
      plan: 'ULTRA',
      interval: 'year',
    });
  });

  it('starts monthly checkout for Unlimited', () => {
    render(<AccountBilling data={base} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Unlimited' }));
    expect(checkoutMutate).toHaveBeenCalledWith({
      plan: 'UNLIMITED',
      interval: 'month',
    });
  });
});

describe('AccountBilling, Premium beside the account plans', () => {
  const highlighted = () =>
    screen
      .getAllByRole('region')
      .filter((el) => el.dataset.highlighted === 'true')
      .map((el) => el.getAttribute('aria-label'));
  const premium = () => screen.getByRole('button', { name: 'Choose Premium' });

  it('buys Premium for the only Free site', () => {
    render(<AccountBilling data={withSites(['a'])} />);
    expect(screen.getByText('For name-a')).toBeInTheDocument();
    fireEvent.click(premium());
    expect(siteCheckoutMutate).toHaveBeenCalledWith({
      siteId: 'a',
      priceId: 'price_y',
    });
    expect(checkoutMutate).not.toHaveBeenCalled();
  });

  it('asks which site when there are several, and never guesses', () => {
    render(<AccountBilling data={withSites(['a', 'b'])} />);
    expect(premium()).toBeDisabled();
    fireEvent.click(premium());
    expect(siteCheckoutMutate).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('For which site?'), {
      target: { value: 'b' },
    });
    fireEvent.click(premium());
    expect(siteCheckoutMutate).toHaveBeenCalledWith({
      siteId: 'b',
      priceId: 'price_y',
    });
  });

  it('tells someone without a site to make one first', () => {
    render(<AccountBilling data={base} />);
    expect(
      screen.getByRole('link', { name: 'Make your first site' }),
    ).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Choose Premium' })).toBeNull();
  });

  it('keeps up when the list of Free sites changes', () => {
    const { rerender } = render(
      <AccountBilling data={withSites(['a', 'b'])} />,
    );
    rerender(<AccountBilling data={withSites(['b'], 2)} />);
    expect(premium()).toBeEnabled();
    fireEvent.click(premium());
    expect(siteCheckoutMutate).toHaveBeenCalledWith({
      siteId: 'b',
      priceId: 'price_y',
    });
  });

  it('leaves Premium out once every site has it', () => {
    render(<AccountBilling data={withSites([], 2)} />);
    expect(screen.queryByRole('region', { name: 'Premium' })).toBeNull();
    expect(highlighted()).toEqual(['Unlimited']);
  });

  it.each([
    ['premium', 'Premium'],
    ['unlimited', 'Unlimited'],
    ['ultra', 'Ultra'],
    ['nonsense', 'Premium'],
  ])('highlights the plan picked on the pricing page: %s', (plan, name) => {
    searchParams = new URLSearchParams({ plan });
    render(<AccountBilling data={withSites(['a'])} />);
    expect(highlighted()).toEqual([name]);
  });
});

describe('AccountBilling right after checkout', () => {
  it('shows activating, disables the buy buttons and refreshes until the plan lands', () => {
    vi.useFakeTimers();
    searchParams = new URLSearchParams('upgrade_success=true');
    render(<AccountBilling data={base} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Payment received. Activating your plan…',
    );
    expect(screen.getByRole('button', { name: 'Choose Ultra' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Choose Unlimited' }),
    ).toBeDisabled();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('drops upgrade_success from the URL so a later reload is not stuck', () => {
    window.history.replaceState(
      null,
      '',
      '/settings/billing?upgrade_success=true',
    );
    searchParams = new URLSearchParams('upgrade_success=true');
    render(<AccountBilling data={base} />);
    expect(window.location.search).toBe('');
  });

  it('stops refreshing after the cap and points to support, buttons still disabled', () => {
    vi.useFakeTimers();
    searchParams = new URLSearchParams('upgrade_success=true');
    render(<AccountBilling data={base} />);
    for (let i = 0; i < 20; i++) {
      act(() => {
        vi.advanceTimersByTime(2000);
      });
    }
    expect(refresh).toHaveBeenCalledTimes(15);
    expect(screen.getByRole('status')).toHaveTextContent(
      'support@flowershow.app',
    );
    expect(screen.getByRole('button', { name: 'Choose Ultra' })).toBeDisabled();
  });

  it('shows nothing extra once the plan is live', () => {
    searchParams = new URLSearchParams('upgrade_success=true');
    render(
      <AccountBilling
        data={{
          ...base,
          plan: 'UNLIMITED',
          interval: 'year',
          status: 'active',
          live: true,
        }}
      />,
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('AccountBilling with a plan', () => {
  const ultra: AccountPlanData = {
    ...base,
    plan: 'ULTRA',
    interval: 'year',
    status: 'active',
    live: true,
    siteCount: 8,
  };

  it('says every site is on Premium, with no picker and no buy cards', () => {
    render(<AccountBilling data={ultra} />);
    expect(
      screen.getByText('Ultra: all 8 sites on Premium'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Choose/ }),
    ).not.toBeInTheDocument();
  });

  it('names Unlimited and a single site', () => {
    render(
      <AccountBilling data={{ ...ultra, plan: 'UNLIMITED', siteCount: 1 }} />,
    );
    expect(
      screen.getByText('Unlimited: all 1 site on Premium'),
    ).toBeInTheDocument();
  });

  it('shows credit and end date, and opens the portal', () => {
    render(
      <AccountBilling
        data={{
          ...ultra,
          creditBalanceCents: 1234,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: new Date('2027-03-05T12:00:00Z'),
        }}
      />,
    );
    expect(screen.getByText(/Credit applied: \$12\.34/)).toBeInTheDocument();
    expect(screen.getByText(/Ends on March 5, 2027/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Manage billing' }));
    expect(portalMutate).toHaveBeenCalled();
  });

  it('shows a granted plan with nothing to manage', () => {
    render(
      <AccountBilling
        data={{
          ...ultra,
          plan: 'UNLIMITED',
          granted: true,
          interval: null,
          currentPeriodEnd: null,
          siteCount: 3,
        }}
      />,
    );
    expect(
      screen.getByText('Unlimited: all 3 sites on Premium'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Given to you by Flowershow/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Manage billing' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Choose/ }),
    ).not.toBeInTheDocument();
  });
});

describe('AccountBilling with a lapsed plan', () => {
  it.each(['canceled', 'incomplete_expired'] as const)(
    'shows the buy cards and credit for a %s plan',
    (status) => {
      render(
        <AccountBilling
          data={{
            ...base,
            plan: 'ULTRA',
            interval: 'year',
            status,
            live: false,
            creditBalanceCents: 1234,
            siteCount: 2,
          }}
        />,
      );
      expect(
        screen.getByRole('button', { name: 'Choose Ultra' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Choose Unlimited' }),
      ).toBeInTheDocument();
      expect(screen.getByText(/Credit applied: \$12\.34/)).toBeInTheDocument();
      expect(screen.queryByText(/on Premium$/)).not.toBeInTheDocument();
    },
  );
});
