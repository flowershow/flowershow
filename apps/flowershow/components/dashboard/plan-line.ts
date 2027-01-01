import type { AccountPlan, Plan } from '@prisma/client';
import type { PaidPlan } from '@/lib/upgrade-events';

export type PlanLine = {
  text: string;
  /** `plan` is the one it suggests; without it, it is no upgrade prompt. */
  cta: { label: string; href: string; plan?: PaidPlan } | null;
};

const BILLING = '/settings/billing';
const PLAN_NAME: Record<AccountPlan, string> = {
  UNLIMITED: 'Unlimited',
  ULTRA: 'Ultra',
};

const sites = (n: number) => `${n} ${n === 1 ? 'site' : 'sites'}`;

/**
 * From about 4 sites Unlimited costs less than Premium on each (see the pricing
 * page). The billing page does the sum with the live prices.
 */
export const suggestsUnlimited = (ownedSites: { plan: Plan }[]) =>
  ownedSites.length >= 4 && ownedSites.every((s) => s.plan !== 'PREMIUM');

/**
 * The one-line plan summary at the top of the dashboard: the account plan if
 * any, else how many of the owner's sites are on Premium, with a nudge to the
 * next step up. `unlimitedPerMonth` is Unlimited's price, e.g. "$10", if known.
 */
export function planLine(
  accountPlan: AccountPlan | null,
  ownedSites: { plan: Plan }[],
  accountPlansEnabled: boolean,
  unlimitedPerMonth: string | null = null,
): PlanLine {
  const total = ownedSites.length;
  if (accountPlan) {
    return {
      text: `${PLAN_NAME[accountPlan]} · ${total === 1 ? 'your site is' : `all ${sites(total)}`} on Premium`,
      cta: { label: 'Billing', href: BILLING },
    };
  }
  const premium = ownedSites.filter((s) => s.plan === 'PREMIUM').length;
  if (premium === 0) {
    return {
      text: 'Free plan · thanks for using Flowershow',
      cta: !accountPlansEnabled
        ? {
            label: 'Upgrade for your own domain',
            href: 'https://flowershow.app/pricing',
            plan: 'PREMIUM',
          }
        : suggestsUnlimited(ownedSites)
          ? {
              label: `Put all ${total} sites on Premium${unlimitedPerMonth ? ` for ${unlimitedPerMonth} a month` : ''}`,
              href: `${BILLING}?plan=unlimited`,
              plan: 'UNLIMITED',
            }
          : {
              label: 'Upgrade for your own domain',
              href: BILLING,
              plan: 'PREMIUM',
            },
    };
  }
  return {
    text:
      premium === total
        ? `Premium on ${total === 1 ? 'your site' : `all ${sites(total)}`}`
        : `Premium on ${premium} of ${sites(total)}`,
    cta: {
      label: 'Unlimited covers every site',
      href: BILLING,
      plan: 'UNLIMITED',
    },
  };
}
