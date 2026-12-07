import { describe, expect, it } from 'vitest';
import { formatAmount, formatVisits, perMonthDisplay } from './price-display';

describe('perMonthDisplay', () => {
  it('shows a monthly price as is', () => {
    expect(perMonthDisplay({ amount: 15, currency: 'USD' }, 'month')).toEqual({
      perMonth: '$15/mo',
      billed: null,
    });
  });

  it('divides a yearly price by twelve and shows what is billed', () => {
    expect(perMonthDisplay({ amount: 120, currency: 'USD' }, 'year')).toEqual({
      perMonth: '$10/mo',
      billed: 'billed $120 yearly',
    });
    expect(perMonthDisplay({ amount: 36, currency: 'USD' }, 'year')).toEqual({
      perMonth: '$3/mo',
      billed: 'billed $36 yearly',
    });
  });

  it('rounds an uneven yearly price to cents', () => {
    expect(
      perMonthDisplay({ amount: 50, currency: 'USD' }, 'year').perMonth,
    ).toBe('$4.17/mo');
  });
});

describe('formatAmount', () => {
  it('keeps cents only when there are some', () => {
    expect(formatAmount(5, 'USD')).toBe('$5');
    expect(formatAmount(4.5, 'USD')).toBe('$4.50');
    expect(formatAmount(10, 'EUR')).toBe('€10');
  });
});

describe('formatVisits', () => {
  it('abbreviates thousands and millions', () => {
    expect(formatVisits(250_000)).toBe('250k');
    expect(formatVisits(1_000_000)).toBe('1M');
    expect(formatVisits(5_000_000)).toBe('5M');
    expect(formatVisits(900)).toBe('900');
  });
});
