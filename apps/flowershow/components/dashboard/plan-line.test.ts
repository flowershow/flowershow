import { describe, expect, it } from 'vitest';
import { planLine } from './plan-line';

const free = { plan: 'FREE' as const };
const premium = { plan: 'PREMIUM' as const };

describe('planLine', () => {
  it('thanks a Free user and points to billing', () => {
    expect(planLine(null, [free, free], true)).toEqual({
      text: 'Free plan · thanks for using Flowershow',
      cta: {
        label: 'Upgrade for your own domain',
        href: '/settings/billing',
        plan: 'PREMIUM',
      },
    });
  });

  it('suggests Unlimited to a Free user with 4 or more sites', () => {
    expect(planLine(null, [free, free, free], true).cta?.label).toBe(
      'Upgrade for your own domain',
    );
    expect(planLine(null, [free, free, free, free], true).cta).toEqual({
      label: 'Put all 4 sites on Premium',
      href: '/settings/billing?plan=unlimited',
      plan: 'UNLIMITED',
    });
    expect(
      planLine(null, [free, free, free, free], true, '$10').cta?.label,
    ).toBe('Put all 4 sites on Premium for $10 a month');
  });

  it('points to pricing while account plans are off', () => {
    expect(planLine(null, [free, free, free, free], false).cta?.href).toBe(
      'https://flowershow.app/pricing',
    );
  });

  it('counts Premium sites and suggests Unlimited', () => {
    expect(planLine(null, [premium, premium, free], true)).toMatchObject({
      text: 'Premium on 2 of 3 sites',
      cta: { label: 'Unlimited covers every site', href: '/settings/billing' },
    });
  });

  it('says every site when all are Premium', () => {
    expect(planLine(null, [premium, premium], true).text).toBe(
      'Premium on all 2 sites',
    );
    expect(planLine(null, [premium], true).text).toBe('Premium on your site');
  });

  it('names the account plan', () => {
    expect(planLine('UNLIMITED', [premium, premium, premium], true)).toEqual({
      text: 'Unlimited · all 3 sites on Premium',
      cta: { label: 'Billing', href: '/settings/billing' },
    });
    expect(planLine('ULTRA', [premium], true).text).toBe(
      'Ultra · your site is on Premium',
    );
  });
});
