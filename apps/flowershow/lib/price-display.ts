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
 * What a price card shows: always the per-month price, so $96 a year is `$8/mo`.
 */
export function perMonthDisplay(
  price: { amount: number; currency: string },
  interval: BillingInterval,
): string {
  return `${perMonthAmount(price, interval)}/mo`;
}

/** As `perMonthDisplay`, for a sentence: `$8`. */
export function perMonthAmount(
  price: { amount: number; currency: string },
  interval: BillingInterval,
): string {
  const amount =
    interval === 'month'
      ? price.amount
      : Math.round((price.amount / 12) * 100) / 100;
  return formatAmount(amount, price.currency);
}

// 250000 -> "250k", 1000000 -> "1M".
export function formatVisits(n: number): string {
  if (n >= 1_000_000) return `${n / 1_000_000}M`;
  if (n >= 1_000) return `${n / 1_000}k`;
  return String(n);
}
