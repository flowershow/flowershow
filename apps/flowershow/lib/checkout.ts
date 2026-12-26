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
  | 'payment_received'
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

const LINK_LIFETIME_S = 60 * 60;

/**
 * The payment link for `buyer` (a site or user id): the open one for this
 * price, or a new one after closing any other. So at most one link can be paid
 * at a time, however often it is asked for.
 */
async function openCheckout(
  buyer: string,
  priceId: string,
  couponId: string | undefined,
  params: Stripe.Checkout.SessionCreateParams,
): Promise<CheckoutResult> {
  const now = Math.floor(Date.now() / 1000);
  // Our links live an hour, so older sessions can't be paid any more. The
  // Stripe account is shared: keep only this buyer's own.
  const recent: Stripe.Checkout.Session[] = [];
  for await (const session of stripe.checkout.sessions.list({
    created: { gte: now - LINK_LIFETIME_S - 60 },
    limit: 100,
  })) {
    if (
      session.client_reference_id === buyer &&
      session.metadata?.platform === FLOWERSHOW_PLATFORM
    ) {
      recent.push(session);
    }
  }

  // Paid, but the webhook hasn't recorded it: don't sell it again.
  for (const session of recent) {
    if (session.status !== 'complete' || !session.subscription) continue;
    const subscription = await stripe.subscriptions.retrieve(
      typeof session.subscription === 'string'
        ? session.subscription
        : session.subscription.id,
    );
    if (isLiveSiteStatus(subscription.status)) {
      return {
        ok: false,
        code: 'payment_received',
        message:
          "The payment went through and the plan is being switched on. Check again in a minute. If it isn't on by then, contact support@flowershow.app instead of paying again.",
      };
    }
  }

  const offer = `${priceId}:${couponId ?? ''}`;
  const open = recent.filter((session) => session.status === 'open');
  const same = open.find((session) => session.metadata?.offer === offer);
  for (const session of open) {
    // Throws if it was paid this very moment, which is what we want.
    if (session !== same) await stripe.checkout.sessions.expire(session.id);
  }
  const result = (session: Stripe.Checkout.Session): CheckoutResult => ({
    ok: true,
    url: session.url,
    priceId,
    couponId,
    expiresAt: new Date(session.expires_at * 1000),
  });
  if (same) return result(same);

  // Two requests at the same moment see the same sessions and send the same
  // key, so they get one link. The key changes every minute, because Stripe
  // repeats a failed response for as long as it stays the same.
  const minute = now - (now % 60);
  return result(
    await stripe.checkout.sessions.create(
      {
        ...params,
        client_reference_id: buyer,
        metadata: { ...params.metadata, offer },
        expires_at: minute + LINK_LIFETIME_S,
      },
      {
        idempotencyKey: `checkout:${buyer}:${offer}:${recent.length}:${minute}`,
      },
    ),
  );
}

/** Premium for one site. */
export async function startSiteCheckout(
  db: Db,
  site: {
    id: string;
    userId: string;
    projectName: string;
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
  const what = `Flowershow Premium for the site "${site.projectName}"`;
  return openCheckout(site.id, priceId, couponId, {
    customer_email: site.user?.email ?? undefined,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
    metadata,
    subscription_data: { metadata, description: what },
    custom_text: { submit: { message: `${what}.` } },
    success_url: `${settings}?upgrade_success=true`,
    cancel_url: `${settings}?upgrade_cancelled=true`,
  });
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
  return openCheckout(userId, priceId, undefined, {
    customer,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    metadata,
    subscription_data: { metadata },
    success_url: `${billing}?upgrade_success=true`,
    cancel_url: `${billing}?upgrade_cancelled=true`,
  });
}
