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
import { log, SeverityNumber } from '@/lib/otel-logger';
import { FLOWERSHOW_PLATFORM, stripe } from '@/lib/stripe';
import { type BundleTierId, getBundleTierId } from '@/lib/stripe-plans';
import type { UpgradeSource } from '@/lib/upgrade-events';

/**
 * Starting a Stripe Checkout, shared by the dashboard (tRPC `stripe.*`) and
 * POST /api/billing/checkout. Nothing here charges anyone: the result is a
 * link to Stripe's page, where a person sees the price and confirms.
 *
 * Callers check that the user owns the site.
 */

type Db = Pick<
  PrismaClient,
  '$transaction' | 'accountSubscription' | 'subscription' | 'user'
>;

export type CheckoutErrorCode =
  | 'already_premium'
  | 'subscription_exists'
  | 'payment_received'
  | 'checkout_busy'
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

export const LINK_LIFETIME_S = 60 * 60;

/** One checkout per user at a time, so two requests can't both open a link. */
async function openCheckout(
  db: Db,
  userId: string,
  ...args: DropFirst<Parameters<typeof findOrCreateSession>>
): Promise<CheckoutResult> {
  return db.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<
        { locked: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(hashtext(${`checkout:${userId}`})) AS locked`;
      if (!row?.locked) {
        return {
          ok: false,
          code: 'checkout_busy',
          message:
            'Another payment link is being made for this account. Try again in a few seconds.',
        };
      }
      return findOrCreateSession(userId, ...args);
    },
    { timeout: 30_000 },
  );
}

type DropFirst<T extends unknown[]> = T extends [unknown, ...infer R]
  ? R
  : never;

/**
 * The payment link for `buyer` (a site id, or the user id for an account
 * plan): the open one for this price, or a new one after closing any other
 * that would pay for the same thing. An account plan covers every site, so it
 * and a link for one of the user's sites close each other.
 */
async function findOrCreateSession(
  userId: string,
  buyer: string,
  priceId: string,
  couponId: string | undefined,
  params: Stripe.Checkout.SessionCreateParams,
): Promise<CheckoutResult> {
  const now = Math.floor(Date.now() / 1000);
  // Our links live an hour, so older sessions can't be paid any more. The
  // Stripe account is shared: keep only this buyer's own.
  const recent: Stripe.Checkout.Session[] = [];
  let scanned = 0;
  for await (const session of stripe.checkout.sessions.list({
    created: { gte: now - LINK_LIFETIME_S - 60 },
    limit: 100,
  })) {
    scanned++;
    if (session.metadata?.platform !== FLOWERSHOW_PLATFORM) continue;
    const ref = session.client_reference_id;
    const forAccount = buyer === userId;
    if (
      ref === buyer ||
      ref === userId ||
      (forAccount && session.metadata.userId === userId)
    ) {
      recent.push(session);
    }
  }
  if (scanned > 500) {
    log('Checkout had to list many Stripe sessions', SeverityNumber.WARN, {
      scanned,
    });
  }

  // Paid, but the webhook hasn't recorded it: don't sell it again.
  for (const session of recent) {
    if (session.status !== 'complete' || !session.subscription) continue;
    // Moving from Premium for a site to an account plan is fine: the site's
    // subscription is folded into it.
    if (buyer === userId && session.client_reference_id !== userId) continue;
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
  const same = open.find(
    (session) =>
      session.client_reference_id === buyer &&
      session.metadata?.offer === offer,
  );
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

  // For a request that is repeated after its answer got lost. The key changes
  // every minute, because Stripe repeats a failed response while it stays the
  // same. The source is in it because Stripe refuses a key whose details differ.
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
        idempotencyKey: `checkout:${buyer}:${offer}:${recent.length}:${minute}:${params.metadata?.source}`,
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
  source: UpgradeSource,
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
  const metadata = {
    siteId: site.id,
    userId: site.userId,
    platform: FLOWERSHOW_PLATFORM,
  };
  const settings = `${cloudBase}/site/${site.id}/settings`;
  const what = `Flowershow Premium for the site "${site.projectName}"`;
  return openCheckout(db, site.userId, site.id, priceId, couponId, {
    customer_email: site.user?.email ?? undefined,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
    metadata: { ...metadata, source },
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
  source: UpgradeSource,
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
  return openCheckout(db, userId, userId, priceId, undefined, {
    customer,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    metadata: { ...metadata, source },
    subscription_data: { metadata },
    success_url: `${billing}?upgrade_success=true`,
    cancel_url: `${billing}?upgrade_cancelled=true`,
  });
}
