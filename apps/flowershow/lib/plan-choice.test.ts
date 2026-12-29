import { describe, expect, it } from 'vitest';
import { comparePlans } from './plan-choice';

const usd = (amount: number) => ({ amount, currency: 'USD' });
const yearly = (siteCount: number) =>
  comparePlans({
    siteCount,
    interval: 'year',
    premium: usd(36),
    unlimited: usd(120),
  });

describe('comparePlans', () => {
  it('turns to Unlimited once Premium on every site costs more', () => {
    expect(yearly(0).highlight).toBe('PREMIUM');
    expect(yearly(3)).toEqual({ highlight: 'PREMIUM', reason: null });
    expect(yearly(4)).toEqual({
      highlight: 'UNLIMITED',
      reason: 'Premium on 4 sites one by one would be $12 a month.',
    });
  });

  it('prefers Unlimited at the same price, and says so', () => {
    expect(
      comparePlans({
        siteCount: 3,
        interval: 'month',
        premium: usd(5),
        unlimited: usd(15),
      }),
    ).toEqual({
      highlight: 'UNLIMITED',
      reason: 'Same price as Premium on 3 sites, and new sites are included.',
    });
  });

  it('makes no claim across currencies or without a price', () => {
    const base = { siteCount: 9, interval: 'year', premium: usd(36) } as const;
    const none = { highlight: 'PREMIUM', reason: null };
    expect(
      comparePlans({ ...base, unlimited: { amount: 1, currency: 'EUR' } }),
    ).toEqual(none);
    expect(comparePlans({ ...base, unlimited: null })).toEqual(none);
  });
});
