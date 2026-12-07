import type { BillingInterval } from '@/lib/account-plans';

// Amounts are in major units and come from Stripe, in the price's own currency.
// Whole amounts drop the cents: $10, not $10.00.
export function formatAmount(amount: number, currency: string): string {
  const whole = Number.isInteger(amount);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * What a price card shows: always the per-month price, plus for a yearly price
 * the amount billed each year. `$10/mo` + `billed $120 yearly`.
 */
export function perMonthDisplay(
  price: { amount: number; currency: string },
  interval: BillingInterval,
): { perMonth: string; billed: string | null } {
  if (interval === 'month') {
    return {
      perMonth: `${formatAmount(price.amount, price.currency)}/mo`,
      billed: null,
    };
  }
  return {
    perMonth: `${formatAmount(Math.round((price.amount / 12) * 100) / 100, price.currency)}/mo`,
    billed: `billed ${formatAmount(price.amount, price.currency)} yearly`,
  };
}

// 250000 -> "250k", 1000000 -> "1M".
export function formatVisits(n: number): string {
  if (n >= 1_000_000) return `${n / 1_000_000}M`;
  if (n >= 1_000) return `${n / 1_000}k`;
  return String(n);
}
