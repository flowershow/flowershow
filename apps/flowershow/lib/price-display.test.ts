import { describe, expect, it } from 'vitest';
import { formatAmount, formatVisits, perMonthDisplay } from './price-display';

describe('perMonthDisplay', () => {
  it('shows a monthly price as is', () => {
    expect(perMonthDisplay({ amount: 17, currency: 'USD' }, 'month')).toBe(
      '$17/mo',
    );
  });

  it('divides a yearly price by twelve', () => {
    expect(perMonthDisplay({ amount: 96, currency: 'USD' }, 'year')).toBe(
      '$8/mo',
    );
    expect(perMonthDisplay({ amount: 24, currency: 'USD' }, 'year')).toBe(
      '$2/mo',
    );
  });

  it('rounds an uneven yearly price to cents', () => {
    expect(perMonthDisplay({ amount: 50, currency: 'USD' }, 'year')).toBe(
      '$4.17/mo',
    );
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
