import { createHash } from 'node:crypto';
import type {
  AccountPlan,
  Plan,
  PlanSource,
  PrismaClient,
} from '@prisma/client';
import type Stripe from 'stripe';
import { env } from '@/env.mjs';
import { getOrCreateStripeCustomer } from '@/lib/account-billing';
import {
  accountPlansEnabled,
  accountPriceId,
  type BillingInterval,
  isLiveSiteStatus,
  premiumPriceIds,
} from '@/lib/account-plans';
import { FLOWERSHOW_PLATFORM, stripe } from '@/lib/stripe';
import { type BundleTierId, getBundleTierId } from '@/lib/stripe-plans';

/**
 * Starting a Stripe Checkout, shared by the dashboard (tRPC `stripe.*`) and
 * POST /api/billing/checkout. Nothing here charges anyone: the result is a
 * link to Stripe's page, where a person sees the price and confirms.
 *
 * Callers check that the user owns the site.
 */

type Db = Pick<PrismaClient, 'accountSubscription' | 'subscription' | 'user'>;

export type CheckoutErrorCode =
  | 'already_premium'
  | 'subscription_exists'
  | 'invalid_price'
  | 'plan_unavailable'
  | 'user_not_found';

export type CheckoutResult =
  | {
      ok: true;
      url: string | null;
      priceId: string;
      couponId: string | undefined;
      expiresAt: Date;
    }
  | { ok: false; code: CheckoutErrorCode; message: string };

const cloudBase = `${process.env.NODE_ENV === 'development' ? 'http' : 'https'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;

// Maps each bundle tier id to its configured Stripe coupon ID. The discount
// percentage itself lives on the coupon in Stripe — the code only knows which
// coupon backs which tier. Undefined = tier not configured -> full price.
export const TIER_COUPON_IDS: Record<BundleTierId, string | undefined> = {
  A: env.STRIPE_BUNDLE_COUPON_A,
  B: env.STRIPE_BUNDLE_COUPON_B,
};

const LINK_WINDOW_MS = 30 * 60 * 1000;

/**
 * Create the session, or return the one already made for the same purchase in
 * this half hour. Asking twice then gives one link, which can be paid once,
 * instead of two that could both be paid. Links last 31 to 61 minutes
 * (Stripe's minimum is 30).
 */
async function createSession(
  params: Stripe.Checkout.SessionCreateParams,
): Promise<{ url: string | null; expiresAt: Date }> {
  const windowStart = Math.floor(Date.now() / LINK_WINDOW_MS) * LINK_WINDOW_MS;
  const expiresAt = new Date(windowStart + 2 * LINK_WINDOW_MS + 60_000);
  const body = { ...params, expires_at: expiresAt.getTime() / 1000 };
  const session = await stripe.checkout.sessions.create(body, {
    // The hash covers everything sent, so any difference is a new session.
    idempotencyKey: `checkout:${createHash('sha256').update(JSON.stringify(body)).digest('hex')}`,
  });
  return { url: session.url, expiresAt };
}

/** Premium for one site. */
export async function startSiteCheckout(
  db: Db,
  site: {
    id: string;
    userId: string;
    plan: Plan | null;
    planSource: PlanSource | null;
    user: { email: string | null } | null;
  },
  priceId: string,
): Promise<CheckoutResult> {
  // Only the Premium prices may be bought per site; a client-supplied
  // account price must never end up attached to a single site.
  if (!premiumPriceIds().has(priceId)) {
    return { ok: false, code: 'invalid_price', message: 'Invalid price' };
  }

  // Dark until account plans launch: today's MANUAL sites keep their
  // upgrade button, as before.
  if (
    accountPlansEnabled() &&
    site.plan === 'PREMIUM' &&
    (site.planSource === 'ACCOUNT' || site.planSource === 'MANUAL')
  ) {
    return {
      ok: false,
      code: 'already_premium',
      message: 'This site is already Premium through your account plan.',
    };
  }

  // One subscription per site. Any that is not over for good blocks a second
  // one (e.g. past due), which would be paid for and then not recorded.
  const existing = await db.subscription.findUnique({
    where: { siteId: site.id },
    select: { status: true },
  });
  if (existing && isLiveSiteStatus(existing.status)) {
    return {
      ok: false,
      code: 'subscription_exists',
      message: 'Site already has an active subscription',
    };
  }

  // Multi-site bundle discount: the more active subscriptions the user
  // already has, the cheaper their next site. The coupon is permanent
  // (duration: forever) and stays attached to this Stripe subscription, so
  // it is grandfathered even if other sites are later cancelled.
  const activeSites = await db.subscription.count({
    where: { status: 'active', site: { userId: site.userId } },
  });
  const tierId = getBundleTierId(activeSites);
  // Account plans replace the bundle ladder; only retired when enabled so
  // turning the flag off is a true rollback.
  const couponId =
    tierId && !accountPlansEnabled() ? TIER_COUPON_IDS[tierId] : undefined;

  // Shared Stripe account: the platform marks the session as ours, so the
  // webhook can tell it apart from other products' checkout sessions. It goes
  // on the subscription too, because checkout metadata does NOT flow through
  // to it and customer.subscription.* events only carry the subscription's own.
  const metadata = { siteId: site.id, platform: FLOWERSHOW_PLATFORM };
  const settings = `${cloudBase}/site/${site.id}/settings`;
  const session = await createSession({
    client_reference_id: site.id,
    customer_email: site.user?.email ?? undefined,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
    metadata,
    subscription_data: { metadata },
    success_url: `${settings}?upgrade_success=true`,
    cancel_url: `${settings}?upgrade_cancelled=true`,
  });
  return { ok: true, priceId, couponId, ...session };
}

/** An account plan (Unlimited / Ultra), which covers every site. */
export async function startAccountCheckout(
  db: Db,
  userId: string,
  plan: AccountPlan,
  interval: BillingInterval,
): Promise<CheckoutResult> {
  if (!accountPlansEnabled()) {
    return {
      ok: false,
      code: 'plan_unavailable',
      message: 'Account plans are not available yet',
    };
  }
  const priceId = accountPriceId(plan, interval);
  if (!priceId) {
    return {
      ok: false,
      code: 'plan_unavailable',
      message: 'This plan is not available',
    };
  }

  // Any account subscription that is not over for good (including
  // `incomplete`, e.g. 3DS pending) blocks a second checkout.
  const existing = await db.accountSubscription.findUnique({
    where: { userId },
    select: { status: true },
  });
  if (existing && isLiveSiteStatus(existing.status)) {
    return {
      ok: false,
      code: 'subscription_exists',
      message: 'You already have an account plan. Change it from Billing.',
    };
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      stripeCustomerId: true,
      accountPlanGrant: true,
    },
  });
  if (!user) {
    return { ok: false, code: 'user_not_found', message: 'User not found' };
  }
  if (user.accountPlanGrant) {
    return {
      ok: false,
      code: 'already_premium',
      message: 'Your account already has a plan.',
    };
  }

  const customer = await getOrCreateStripeCustomer(user);
  // On both the session and the subscription, as for a site.
  const metadata = { platform: FLOWERSHOW_PLATFORM, kind: 'account', userId };
  const billing = `${cloudBase}/settings/billing`;
  const session = await createSession({
    customer,
    mode: 'subscription',
    payment_method_types: ['card'],
    client_reference_id: userId,
    line_items: [{ price: priceId, quantity: 1 }],
    metadata,
    subscription_data: { metadata },
    success_url: `${billing}?upgrade_success=true`,
    cancel_url: `${billing}?upgrade_cancelled=true`,
  });
  return { ok: true, priceId, couponId: undefined, ...session };
}
