import type { AccountPlan, Plan } from '@prisma/client';

export type PlanLine = {
  text: string;
  cta: { label: string; href: string } | null;
};

const BILLING = '/settings/billing';
const PLAN_NAME: Record<AccountPlan, string> = {
  UNLIMITED: 'Unlimited',
  ULTRA: 'Ultra',
};

const sites = (n: number) => `${n} ${n === 1 ? 'site' : 'sites'}`;

/**
 * The one-line plan summary at the top of the dashboard: the account plan if
 * any, else how many of the owner's sites are on Premium, with a nudge to the
 * next step up.
 */
export function planLine(
  accountPlan: AccountPlan | null,
  ownedSites: { plan: Plan }[],
  accountPlansEnabled: boolean,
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
      // From about 4 sites Unlimited costs less than Premium on each (see the
      // pricing page). The billing page does the sum with the live prices.
      cta: !accountPlansEnabled
        ? {
            label: 'Upgrade for your own domain',
            href: 'https://flowershow.app/pricing',
          }
        : total >= 4
          ? {
              label: `Put all ${total} sites on Premium`,
              href: `${BILLING}?plan=unlimited`,
            }
          : { label: 'Upgrade for your own domain', href: BILLING },
    };
  }
  return {
    text:
      premium === total
        ? `Premium on ${total === 1 ? 'your site' : `all ${sites(total)}`}`
        : `Premium on ${premium} of ${sites(total)}`,
    cta: { label: 'Unlimited covers every site', href: BILLING },
  };
}
