import type { BillingInterval } from '@/lib/account-plans';
import { formatAmount } from '@/lib/price-display';

type Price = { amount: number; currency: string };

/**
 * Premium for one site beside Unlimited for all of them, for an account with
 * `siteCount` sites to pay for: which one to highlight, and the sum behind it. Prices are
 * the live ones, so the break-even point moves with them.
 */
export function comparePlans({
  siteCount,
  interval,
  premium,
  unlimited,
}: {
  siteCount: number;
  interval: BillingInterval;
  premium: Price | null;
  unlimited: Price | null;
}): { highlight: 'PREMIUM' | 'UNLIMITED'; reason: string | null } {
  if (!premium || !unlimited || premium.currency !== unlimited.currency) {
    return { highlight: 'PREMIUM', reason: null };
  }
  const separately = siteCount * premium.amount;
  if (separately < unlimited.amount) {
    return { highlight: 'PREMIUM', reason: null };
  }
  if (separately === unlimited.amount) {
    return {
      highlight: 'UNLIMITED',
      reason: `Same price as Premium on ${siteCount} sites, and new sites are included.`,
    };
  }
  const perMonth = interval === 'year' ? separately / 12 : separately;
  return {
    highlight: 'UNLIMITED',
    reason: `Premium on ${siteCount} sites one by one would be ${formatAmount(Math.round(perMonth * 100) / 100, premium.currency)} a month.`,
  };
}
