import type { AccountPlan } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { env } from '@/env.mjs';
import {
  ACCOUNT_PLAN_VISIT_ALLOWANCE,
  ACCOUNT_PORTAL_CONFIG_IDS,
  accountPlansEnabled,
  accountPriceId,
  type BillingInterval,
  isCoveringAccountStatus,
  isFreeGrant,
  isLiveSiteStatus,
  premiumInterval,
  premiumPriceId,
  stripeMode,
} from '@/lib/account-plans';
import {
  type CheckoutErrorCode,
  type CheckoutResult,
  startAccountCheckout,
  startSiteCheckout,
} from '@/lib/checkout';
import { log, SeverityNumber } from '@/lib/otel-logger';
import { canAdminSite, isSiteOwner, siteAuthzSelect } from '@/lib/site-authz';
import { stripe } from '@/lib/stripe';
import { BUNDLE_TIERS, getBundleTierId } from '@/lib/stripe-plans';
import {
  cachedStripeMeta,
  getPriceAmount,
  getTierPercentOff,
} from '@/lib/stripe-prices';
import { trackUpgrade } from '@/lib/track-upgrade';
import { UPGRADE_SOURCES } from '@/lib/upgrade-events';
import { createTRPCRouter, protectedProcedure } from '../trpc';

const protocol =
  process.env.NODE_ENV === 'development' ? 'http://' : 'https://';

const cloudBase = `${protocol}${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;
const returnURLBase = `${cloudBase}/site`;

// Only for analytics, so a value we don't know never stops a payment.
const upgradeSource = z
  .enum(UPGRADE_SOURCES)
  .default('unknown')
  .catch('unknown');

const CHECKOUT_ERROR_TRPC_CODE = {
  already_premium: 'BAD_REQUEST',
  subscription_exists: 'BAD_REQUEST',
  payment_received: 'BAD_REQUEST',
  checkout_busy: 'CONFLICT',
  invalid_price: 'BAD_REQUEST',
  plan_unavailable: 'PRECONDITION_FAILED',
  user_not_found: 'NOT_FOUND',
} as const satisfies Record<CheckoutErrorCode, string>;

/**
 * The user's sites that would each cost a Premium: not those with a manual
 * grant. A site on a free Stripe subscription counts: its owner pays next.
 */
const payableSites = (userId: string) => ({
  userId,
  isTemporary: false,
  OR: [
    { plan: 'FREE' as const },
    { planSource: { in: ['SITE' as const, 'ACCOUNT' as const] } },
  ],
});

/** Dark: no Stripe lookups for plans nobody can buy yet. */
async function accountPlanPrice(plan: AccountPlan, interval: BillingInterval) {
  const priceId = accountPlansEnabled() ? accountPriceId(plan, interval) : null;
  return priceId ? getPriceAmount(priceId) : null;
}

/** The link for the client, or the matching tRPC error. */
function checkoutUrl(result: CheckoutResult): { url: string | null } {
  if (!result.ok) {
    throw new TRPCError({
      code: CHECKOUT_ERROR_TRPC_CODE[result.code],
      message: result.message,
    });
  }
  return { url: result.url };
}

export const stripeRouter = createTRPCRouter({
  cancelSubscription: protectedProcedure
    .input(
      z.object({
        siteId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        include: { subscription: true },
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (!isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Not authorized',
        });
      }

      if (!site.subscription?.stripeSubscriptionId) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'No active subscription found',
        });
      }

      // Cancel the subscription immediately
      await stripe.subscriptions.cancel(site.subscription.stripeSubscriptionId);

      return { success: true };
    }),
  createCheckoutSession: protectedProcedure
    .input(
      z.object({
        siteId: z.string(),
        priceId: z.string(),
        source: upgradeSource,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        include: { user: true },
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (!isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Not authorized',
        });
      }

      const link = checkoutUrl(
        await startSiteCheckout(ctx.db, site, input.priceId, input.source),
      );
      if (link.url) {
        await trackUpgrade(ctx.db, 'checkout_started', site.userId, {
          source: input.source,
          plan: 'PREMIUM',
          interval: premiumInterval(input.priceId) ?? 'month',
        });
      }
      return link;
    }),

  // Account-level plan (Unlimited / Ultra). Dark until accountPlansEnabled().
  // The client sends { plan, interval }, never a price id.
  createAccountCheckoutSession: protectedProcedure
    .input(
      z.object({
        plan: z.enum(['UNLIMITED', 'ULTRA']),
        interval: z.enum(['month', 'year']),
        source: upgradeSource,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const { plan, interval, source } = input;
      const link = checkoutUrl(
        await startAccountCheckout(ctx.db, userId, plan, interval, source),
      );
      if (link.url) {
        await trackUpgrade(ctx.db, 'checkout_started', userId, {
          source,
          plan,
          interval,
        });
      }
      return link;
    }),

  // Everything the billing page needs about the account plan. Amounts are read
  // live from Stripe; the credit is the customer's balance (negative = credit).
  getAccountPlan: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const [account, user, siteCount, payableSiteCount, freeSites] =
      await Promise.all([
        ctx.db.accountSubscription.findUnique({ where: { userId } }),
        ctx.db.user.findUnique({
          where: { id: userId },
          select: { stripeCustomerId: true, accountPlanGrant: true },
        }),
        ctx.db.site.count({ where: { userId, isTemporary: false } }),
        ctx.db.site.count({ where: payableSites(userId) }),
        ctx.db.site.findMany({
          where: { userId, isTemporary: false, plan: 'FREE' },
          select: {
            id: true,
            projectName: true,
            subscription: { select: { status: true } },
          },
          orderBy: { projectName: 'asc' },
        }),
      ]);

    const premiumPriceIds = {
      month: premiumPriceId('month'),
      year: premiumPriceId('year'),
    };
    const premiumPrice = async (interval: BillingInterval) =>
      accountPlansEnabled() ? getPriceAmount(premiumPriceIds[interval]) : null;
    const [
      unlMonth,
      unlYear,
      ultraMonth,
      ultraYear,
      premiumMonth,
      premiumYear,
      creditBalanceCents,
    ] = await Promise.all([
      accountPlanPrice('UNLIMITED', 'month'),
      accountPlanPrice('UNLIMITED', 'year'),
      accountPlanPrice('ULTRA', 'month'),
      accountPlanPrice('ULTRA', 'year'),
      premiumPrice('month'),
      premiumPrice('year'),
      (async () => {
        if (!user?.stripeCustomerId) return 0;
        try {
          const customer = await stripe.customers.retrieve(
            user.stripeCustomerId,
          );
          return customer.deleted ? 0 : Math.max(0, -customer.balance);
        } catch (error) {
          log('Account credit balance lookup failed', SeverityNumber.ERROR, {
            stripeCustomerId: user.stripeCustomerId,
            error: error instanceof Error ? error.message : String(error),
          });
          return 0;
        }
      })(),
    ]);

    // Same predicate checkout uses: a lapsed plan is bought again, not managed.
    const paidLive = !!account && isLiveSiteStatus(account.status);
    // A plan granted by hand has nothing in Stripe to show or manage. A live
    // paid plan wins, so its owner can still manage or cancel it.
    const grant = paidLive ? null : (user?.accountPlanGrant ?? null);
    return {
      enabled: accountPlansEnabled(),
      plan: grant ?? account?.plan ?? null,
      granted: grant !== null,
      interval: grant ? null : (account?.interval ?? null),
      status: grant ? ('active' as const) : (account?.status ?? null),
      live: paidLive || grant !== null,
      cancelAtPeriodEnd: grant ? false : (account?.cancelAtPeriodEnd ?? false),
      currentPeriodEnd: grant ? null : (account?.currentPeriodEnd ?? null),
      visitAllowance: ACCOUNT_PLAN_VISIT_ALLOWANCE,
      creditBalanceCents,
      prices: {
        UNLIMITED: { month: unlMonth, year: unlYear },
        ULTRA: { month: ultraMonth, year: ultraYear },
      },
      siteCount,
      payableSiteCount,
      // Premium for one site, sold beside the account plans. A site with a
      // subscription that isn't over can't be bought again (see checkout).
      premium: {
        prices: { month: premiumMonth, year: premiumYear },
        priceIds: premiumPriceIds,
        sites: freeSites
          .filter(
            (s) => !s.subscription || !isLiveSiteStatus(s.subscription.status),
          )
          .map((s) => ({ id: s.id, name: s.projectName })),
      },
    };
  }),

  getAccountBillingPortal: protectedProcedure.mutation(async ({ ctx }) => {
    const user = await ctx.db.user.findUnique({
      where: { id: ctx.session.user.id },
      select: { stripeCustomerId: true },
    });
    if (!user?.stripeCustomerId) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'No billing account found',
      });
    }
    const configuration = ACCOUNT_PORTAL_CONFIG_IDS[stripeMode()];
    const portalSession = await stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: `${cloudBase}/settings/billing`,
      ...(configuration && { configuration }),
    });
    return { url: portalSession.url };
  }),

  // Returns the bundle-discount context for the current user, with all money
  // amounts read live from Stripe (prices + coupon percentages). Drives the
  // pricing ladder shown in Billing so the owner can change amounts entirely
  // in Stripe with no code change.
  getBundleInfo: protectedProcedure.query(async ({ ctx }) => {
    const activeSiteCount = await ctx.db.subscription.count({
      where: { status: 'active', site: { userId: ctx.session.user.id } },
    });

    const priceIds = {
      month: premiumPriceId('month'),
      year: premiumPriceId('year'),
    };
    const [
      monthPrice,
      yearPrice,
      tierPercents,
      siteCount,
      payableSiteCount,
      unlimitedMonth,
      unlimitedYear,
    ] = await Promise.all([
      getPriceAmount(priceIds.month),
      getPriceAmount(priceIds.year),
      Promise.all(BUNDLE_TIERS.map((tier) => getTierPercentOff(tier.id))),
      ctx.db.site.count({
        where: { userId: ctx.session.user.id, isTemporary: false },
      }),
      ctx.db.site.count({ where: payableSites(ctx.session.user.id) }),
      accountPlanPrice('UNLIMITED', 'month'),
      accountPlanPrice('UNLIMITED', 'year'),
    ]);

    // Ladder rows: full price + one row per configured tier, with the live
    // percentage pulled from each tier's Stripe coupon.
    const tiers = BUNDLE_TIERS.map((tier, i) => ({
      id: tier.id,
      minExistingSites: tier.minExistingSites,
      percentOff: tierPercents[i] ?? 0,
    }));

    const nextTierId = getBundleTierId(activeSiteCount);
    const nextSiteDiscountPercent = nextTierId
      ? (tiers.find((t) => t.id === nextTierId)?.percentOff ?? 0)
      : 0;

    return {
      activeSiteCount,
      prices: { month: monthPrice, year: yearPrice },
      // The Premium prices to check out with (the client never reads env ids).
      priceIds,
      tiers,
      nextSiteDiscountPercent,
      siteCount,
      payableSiteCount,
      unlimitedPrices: { month: unlimitedMonth, year: unlimitedYear },
    };
  }),

  getBillingPortal: protectedProcedure
    .input(
      z.object({
        siteId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        include: { subscription: true },
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (!isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Not authorized',
        });
      }

      if (!site.subscription?.stripeCustomerId) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'No active subscription found',
        });
      }

      const portalSession = await stripe.billingPortal.sessions.create({
        customer: site.subscription.stripeCustomerId,
        return_url: `${returnURLBase}/${input.siteId}/settings`,
      });

      return { url: portalSession.url };
    }),

  // What the site settings billing panel needs. Settings are for admins, so
  // anyone below admin is FORBIDDEN. Billing is owner-only: an admin gets null
  // (never an error, so the settings page's Promise.all stays safe). No Stripe
  // calls.
  getSiteBillingStatus: protectedProcedure
    .input(z.object({ siteId: z.string() }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteAuthzSelect(userId),
      });
      if (!site) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
      }
      if (!canAdminSite(userId, site)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not authorized' });
      }
      if (!isSiteOwner(userId, site)) return null;

      const [account, user, siteCount] = await Promise.all([
        ctx.db.accountSubscription.findUnique({
          where: { userId },
          select: { plan: true, status: true },
        }),
        ctx.db.user.findUnique({
          where: { id: userId },
          select: { accountPlanGrant: true },
        }),
        ctx.db.site.count({ where: { userId, isTemporary: false } }),
      ]);
      return {
        siteCount,
        planSource: site.planSource,
        // A covering paid plan first, as on the Billing page.
        accountPlan:
          (account && isCoveringAccountStatus(account.status)
            ? account.plan
            : null) ??
          user?.accountPlanGrant ??
          null,
      };
    }),

  getSiteSubscription: protectedProcedure
    .input(
      z.object({
        siteId: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        include: { subscription: true },
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (!isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Not authorized',
        });
      }

      if (!site.subscription) {
        return null;
      }

      // Look up the actual discount applied to this subscription in Stripe so
      // the billing UI can show the real charged price. The discount isn't
      // stored locally (no schema change), so we read it live. Best-effort:
      // any failure just falls back to no discount / full price.
      let discountPercent = 0;
      // In the free period we gave it (scripts/grant-premium.ts); not stored.
      let granted = false;
      if (site.subscription.stripeSubscriptionId) {
        try {
          const subId = site.subscription.stripeSubscriptionId;
          const stripeSub = await cachedStripeMeta(`sub:${subId}`, () =>
            // Expand the discounts' coupons: on newer API versions
            // `subscription.discounts` is an array of IDs unless expanded, so
            // without this the coupon's `percent_off` would be unreadable.
            stripe.subscriptions.retrieve(subId, {
              expand: ['discounts.coupon'],
            }),
          );
          // Support both the legacy single `discount` field and the newer
          // `discounts` array. Coupons are percentage-based (see bundle setup).
          const coupon =
            (stripeSub as any).discount?.coupon ??
            (stripeSub as any).discounts?.[0]?.coupon ??
            (stripeSub as any).discounts?.[0];
          discountPercent = coupon?.percent_off ?? 0;
          granted = isFreeGrant(stripeSub);
        } catch {
          // ignore — fall back to full price display
        }
      }

      // The price this subscriber actually pays, which can be an older one
      // than today's Premium price (e.g. a legacy yearly price).
      const ownPrice = site.subscription.stripePriceId
        ? await getPriceAmount(site.subscription.stripePriceId)
        : null;

      return { ...site.subscription, discountPercent, ownPrice, granted };
    }),
});
