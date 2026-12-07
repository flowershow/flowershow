import type {
  AccountPlan,
  Plan,
  PlanSource,
  SubscriptionStatus,
} from '@prisma/client';
import { env } from '@/env.mjs';

// Account plans stay dark until phase 3 (`flowershow-a7k`) flips this in code
// and fills in the live ACCOUNT_PRICE_IDS below. Local `next dev` turns them
// on so they can be tried (scripts/test-env); Vercel sets VERCEL=1 on every
// build and runtime, so no deployment can.
export function accountPlansLiveIn(runtime: {
  nodeEnv?: string;
  vercel?: string;
}): boolean {
  return runtime.nodeEnv === 'development' && !runtime.vercel;
}
export const ACCOUNT_PLANS_LIVE = accountPlansLiveIn({
  nodeEnv: process.env.NODE_ENV,
  vercel: process.env.VERCEL,
});

// Soft monthly visit allowance per account plan, pooled across all the
// account's sites. Advisory only: shown in the UI, not enforced or monitored.
export const ACCOUNT_PLAN_VISIT_ALLOWANCE: Readonly<
  Record<AccountPlan, number>
> = { UNLIMITED: 250_000, ULTRA: 1_000_000 };

export type BillingInterval = 'month' | 'year';

// Price ids are code constants (not env vars, not amounts). Test ids come from
// the setup script in the private flowershow/product repo
// (scripts/stripe-account-plans-setup.mjs), which prints PREMIUM_PRICE_IDS and
// ACCOUNT_PRICE_IDS; live stays null until the live prices exist. Both modes
// are the Datopian (Viderum Inc) Stripe account, acct_1GV04eCymwsModW3.
export const ACCOUNT_PRICE_IDS: Readonly<
  Record<
    'test' | 'live',
    Record<AccountPlan, Record<BillingInterval, string | null>>
  >
> = {
  test: {
    UNLIMITED: {
      month: 'price_1Uk1WBCymwsModW3Lo6ZKFxg',
      year: 'price_1Uk1WCCymwsModW3LzoVGwcm',
    },
    ULTRA: {
      month: 'price_1Uk1WDCymwsModW3c6LnJAR4',
      year: 'price_1Uk1WDCymwsModW3oVV6VL6A',
    },
  },
  live: {
    UNLIMITED: { month: null, year: null },
    ULTRA: { month: null, year: null },
  },
};

// Per-site Premium. Null falls back to the env price ids, so live keeps
// selling the current Premium prices until the new ones exist.
export const PREMIUM_PRICE_IDS: Readonly<
  Record<'test' | 'live', Record<BillingInterval, string | null>>
> = {
  test: {
    month: 'price_1Uk1WACymwsModW3K1btidTR',
    year: 'price_1Uk1WBCymwsModW3vAncVw3i',
  },
  live: { month: null, year: null },
};

// A portal of its own, so account customers can switch only between account
// plans (never to per-site Premium). Null falls back to the default portal.
export const ACCOUNT_PORTAL_CONFIG_IDS: Readonly<
  Record<'test' | 'live', string | null>
> = {
  test: 'bpc_1Uk0ufCymwsModW35Kc1m9Hn',
  live: null,
};

export function stripeMode(): 'test' | 'live' {
  return /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY ?? '') ? 'live' : 'test';
}

const PLANS: AccountPlan[] = ['UNLIMITED', 'ULTRA'];
const INTERVALS: BillingInterval[] = ['month', 'year'];

export function accountPriceId(
  plan: AccountPlan,
  interval: BillingInterval,
): string | null {
  return ACCOUNT_PRICE_IDS[stripeMode()][plan][interval];
}

export function accountPlanForPriceId(
  priceId: string,
): { plan: AccountPlan; interval: BillingInterval } | null {
  for (const plan of PLANS) {
    for (const interval of INTERVALS) {
      if (accountPriceId(plan, interval) === priceId) {
        return { plan, interval };
      }
    }
  }
  return null;
}

// `live` is a test seam; production callers use the default.
export function accountPlansEnabled(
  live: boolean = ACCOUNT_PLANS_LIVE,
): boolean {
  return (
    live &&
    PLANS.every((plan) =>
      INTERVALS.every((interval) => accountPriceId(plan, interval) !== null),
    )
  );
}

// A per-site subscription keeps its site Premium unless it is over for good.
export function isLiveSiteStatus(status: SubscriptionStatus | string): boolean {
  return status !== 'canceled' && status !== 'incomplete_expired';
}

// PREMIUM with a null source is an admin grant (an admin who forgot the column).
// A FREE site is never manual, whatever its source says.
export function isManualSite(site: {
  plan: Plan;
  planSource: PlanSource | null;
}): boolean {
  return (
    site.plan === 'PREMIUM' &&
    (site.planSource === 'MANUAL' || site.planSource === null)
  );
}

// An account subscription covers sites only while it is actually paying.
export function isCoveringAccountStatus(
  status: SubscriptionStatus | string,
): boolean {
  return status === 'active' || status === 'trialing' || status === 'past_due';
}

function envPremiumPriceId(interval: BillingInterval): string {
  return interval === 'month'
    ? env.NEXT_PUBLIC_STRIPE_PREMIUM_MONTHLY_PRICE_ID
    : env.NEXT_PUBLIC_STRIPE_PREMIUM_YEARLY_PRICE_ID;
}

// The Premium price to sell now: the code id for this Stripe mode, else env.
// Code ids only apply with account plans live (same launch switch): deployed
// previews run on Stripe sandboxes where the test-mode ids do not exist.
// `live` is a test seam; production callers use the default.
export function premiumPriceId(
  interval: BillingInterval,
  live: boolean = ACCOUNT_PLANS_LIVE,
): string {
  const codeId = live ? PREMIUM_PRICE_IDS[stripeMode()][interval] : null;
  return codeId ?? envPremiumPriceId(interval);
}

// Every Premium price we recognise: the code ids for this Stripe mode plus the
// env ids, so subscribers on an older Premium price stay recognised.
export function premiumPriceIds(): ReadonlySet<string> {
  return new Set(
    INTERVALS.flatMap((interval) => [
      PREMIUM_PRICE_IDS[stripeMode()][interval],
      envPremiumPriceId(interval),
    ]).filter((id): id is string => Boolean(id)),
  );
}

// Account billing page; the MCP upgrade hint links here.
export function accountBillingUrl(): string {
  return `https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/settings/billing`;
}
