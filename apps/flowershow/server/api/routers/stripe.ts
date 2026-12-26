import type { AccountPlan } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { env } from '@/env.mjs';
import { getOrCreateStripeCustomer } from '@/lib/account-billing';
import {
  ACCOUNT_PLAN_VISIT_ALLOWANCE,
  ACCOUNT_PORTAL_CONFIG_IDS,
  accountPlansEnabled,
  accountPriceId,
  type BillingInterval,
  isCoveringAccountStatus,
  isLiveSiteStatus,
  premiumPriceId,
  premiumPriceIds,
  stripeMode,
} from '@/lib/account-plans';
import { log, SeverityNumber } from '@/lib/otel-logger';
import { canAdminSite, isSiteOwner, siteAuthzSelect } from '@/lib/site-authz';
import { FLOWERSHOW_PLATFORM, stripe } from '@/lib/stripe';
import type { BundleTierId } from '@/lib/stripe-plans';
import { BUNDLE_TIERS, getBundleTierId } from '@/lib/stripe-plans';
import { createTRPCRouter, protectedProcedure } from '../trpc';

const protocol =
  process.env.NODE_ENV === 'development' ? 'http://' : 'https://';

const cloudBase = `${protocol}${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;
const returnURLBase = `${cloudBase}/site`;

// Maps each bundle tier id to its configured Stripe coupon ID. The discount
// percentage itself lives on the coupon in Stripe — the code only knows which
// coupon backs which tier. Undefined = tier not configured -> full price.
const TIER_COUPON_IDS: Record<BundleTierId, string | undefined> = {
  A: env.STRIPE_BUNDLE_COUPON_A,
  B: env.STRIPE_BUNDLE_COUPON_B,
};

// Small in-process TTL cache so we don't hit Stripe for coupon/price metadata
// on every settings-page load. Coupons and prices change rarely; a few minutes
// of staleness is fine. Keyed by a caller-supplied string.
const STRIPE_META_TTL_MS = 5 * 60 * 1000;
const stripeMetaCache = new Map<string, { value: unknown; expires: number }>();

async function cachedStripeMeta<T>(
  key: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const hit = stripeMetaCache.get(key);
  if (hit && hit.expires > Date.now()) {
    return hit.value as T;
  }
  const value = await fetcher();
  stripeMetaCache.set(key, { value, expires: Date.now() + STRIPE_META_TTL_MS });
  return value;
}

// Reads a coupon's live percent_off from Stripe (0 if unconfigured/missing).
async function getTierPercentOff(tierId: BundleTierId): Promise<number> {
  const couponId = TIER_COUPON_IDS[tierId];
  if (!couponId) return 0;
  return cachedStripeMeta(`coupon:${couponId}`, async () => {
    try {
      const coupon = await stripe.coupons.retrieve(couponId);
      return coupon.percent_off ?? 0;
    } catch {
      return 0;
    }
  });
}

// Reads a Stripe price's live amount (major units) and currency.
async function getPriceAmount(
  priceId: string,
): Promise<{ amount: number; currency: string } | null> {
  return cachedStripeMeta(`price:${priceId}`, async () => {
    try {
      const price = await stripe.prices.retrieve(priceId);
      if (price.unit_amount == null) return null;
      return {
        amount: price.unit_amount / 100,
        currency: (price.currency ?? 'usd').toUpperCase(),
      };
    } catch {
      return null;
    }
  });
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
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        include: { user: true },
      });

      // A pull request preview is deleted later; the subscription would not be.
      if (!site || site.previewPrNumber != null) {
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

      // Only the Premium prices may be bought per site; a client-supplied
      // account price must never end up attached to a single site.
      if (!premiumPriceIds().has(input.priceId)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Invalid price',
        });
      }

      // Dark until account plans launch: today's MANUAL sites keep their
      // upgrade button, as before.
      if (
        accountPlansEnabled() &&
        site.plan === 'PREMIUM' &&
        (site.planSource === 'ACCOUNT' || site.planSource === 'MANUAL')
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This site is already Premium through your account plan.',
        });
      }

      // Check if site already has an active subscription
      const existingSubscription = await ctx.db.subscription.findUnique({
        where: { siteId: input.siteId },
      });

      if (existingSubscription && existingSubscription.status === 'active') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Site already has an active subscription',
        });
      }

      // Multi-site bundle discount: the more active subscriptions the user
      // already has, the cheaper their next site. The coupon is permanent
      // (duration: forever) and stays attached to this Stripe subscription, so
      // it is grandfathered even if other sites are later cancelled.
      const existingActiveSites = await ctx.db.subscription.count({
        where: { status: 'active', site: { userId: ctx.session.user.id } },
      });
      const tierId = getBundleTierId(existingActiveSites);
      // Account plans replace the bundle ladder; only retired when enabled so
      // turning the flag off is a true rollback.
      const couponId =
        tierId && !accountPlansEnabled() ? TIER_COUPON_IDS[tierId] : undefined;

      const checkoutSession = await stripe.checkout.sessions.create({
        client_reference_id: input.siteId,
        customer_email: site.user?.email ?? undefined,
        mode: 'subscription',
        payment_method_types: ['card'],
        line_items: [
          {
            price: input.priceId,
            quantity: 1,
          },
        ],
        ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
        metadata: {
          siteId: input.siteId,
          // Shared Stripe account: mark this session as ours so the webhook can
          // tell it apart from other products' checkout sessions.
          platform: FLOWERSHOW_PLATFORM,
        },
        // Propagate the platform marker onto the subscription Stripe creates.
        // Checkout metadata does NOT flow through to the subscription, and
        // customer.subscription.* webhook events only carry the subscription's
        // own metadata — this is what lets the webhook identify our subs.
        subscription_data: {
          metadata: {
            siteId: input.siteId,
            platform: FLOWERSHOW_PLATFORM,
          },
        },
        success_url: `${returnURLBase}/${input.siteId}/settings?upgrade_success=true`,
        cancel_url: `${returnURLBase}/${input.siteId}/settings?upgrade_cancelled=true`,
      });

      return { url: checkoutSession.url };
    }),

  // Account-level plan (Unlimited / Ultra). Dark until accountPlansEnabled().
  // The client sends { plan, interval }, never a price id.
  createAccountCheckoutSession: protectedProcedure
    .input(
      z.object({
        plan: z.enum(['UNLIMITED', 'ULTRA']),
        interval: z.enum(['month', 'year']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      if (!accountPlansEnabled()) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Account plans are not available yet',
        });
      }

      const priceId = accountPriceId(input.plan, input.interval);
      if (!priceId) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'This plan is not available',
        });
      }

      // Any account subscription that is not over for good (including
      // `incomplete`, e.g. 3DS pending) blocks a second checkout.
      const existing = await ctx.db.accountSubscription.findUnique({
        where: { userId },
        select: { status: true },
      });
      if (existing && isLiveSiteStatus(existing.status)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'You already have an account plan. Change it from Billing.',
        });
      }

      const user = await ctx.db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          stripeCustomerId: true,
          accountPlanGrant: true,
        },
      });
      if (!user) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found' });
      }
      if (user.accountPlanGrant) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Your account already has a plan.',
        });
      }

      const customer = await getOrCreateStripeCustomer(user);

      // Metadata goes on both the session and the subscription: checkout
      // metadata does not flow to the subscription, and subscription webhooks
      // only carry the subscription's own metadata.
      const metadata = {
        platform: FLOWERSHOW_PLATFORM,
        kind: 'account',
        userId,
      };
      const checkoutSession = await stripe.checkout.sessions.create({
        customer,
        mode: 'subscription',
        payment_method_types: ['card'],
        client_reference_id: userId,
        line_items: [{ price: priceId, quantity: 1 }],
        metadata,
        subscription_data: { metadata },
        success_url: `${cloudBase}/settings/billing?upgrade_success=true`,
        cancel_url: `${cloudBase}/settings/billing?upgrade_cancelled=true`,
      });

      return { url: checkoutSession.url };
    }),

  // Everything the billing page needs about the account plan. Amounts are read
  // live from Stripe; the credit is the customer's balance (negative = credit).
  getAccountPlan: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;
    const [account, user, siteCount] = await Promise.all([
      ctx.db.accountSubscription.findUnique({ where: { userId } }),
      ctx.db.user.findUnique({
        where: { id: userId },
        select: { stripeCustomerId: true, accountPlanGrant: true },
      }),
      ctx.db.site.count({ where: { userId, isTemporary: false } }),
    ]);

    const priceFor = async (plan: AccountPlan, interval: BillingInterval) => {
      // Dark: no Stripe lookups for plans nobody can buy yet.
      const priceId = accountPlansEnabled()
        ? accountPriceId(plan, interval)
        : null;
      return priceId ? getPriceAmount(priceId) : null;
    };
    const [unlMonth, unlYear, ultraMonth, ultraYear, creditBalanceCents] =
      await Promise.all([
        priceFor('UNLIMITED', 'month'),
        priceFor('UNLIMITED', 'year'),
        priceFor('ULTRA', 'month'),
        priceFor('ULTRA', 'year'),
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
    const [monthPrice, yearPrice, tierPercents] = await Promise.all([
      getPriceAmount(priceIds.month),
      getPriceAmount(priceIds.year),
      Promise.all(BUNDLE_TIERS.map((tier) => getTierPercentOff(tier.id))),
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

      const [account, user] = await Promise.all([
        ctx.db.accountSubscription.findUnique({
          where: { userId },
          select: { plan: true, status: true },
        }),
        ctx.db.user.findUnique({
          where: { id: userId },
          select: { accountPlanGrant: true },
        }),
      ]);
      return {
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
        } catch {
          // ignore — fall back to full price display
        }
      }

      // The price this subscriber actually pays, which can be an older one
      // than today's Premium price (e.g. a legacy yearly price).
      const ownPrice = site.subscription.stripePriceId
        ? await getPriceAmount(site.subscription.stripePriceId)
        : null;

      return { ...site.subscription, discountPercent, ownPrice };
    }),
});
