/**
 * Give a site Premium for free for a year, as a Stripe subscription that ends
 * by itself.
 *
 * The subscription is free through a coupon that applies once, belongs to a
 * new Stripe customer with no card, and is set to end at its period end, so it
 * can never charge anyone. When Stripe ends it the webhook takes the site back
 * to whatever its owner pays for, as for any subscription. The owner can keep
 * Premium from the billing portal: reactivate the plan and add a card.
 *
 * USAGE (from apps/flowershow, with production env vars set):
 *
 *   npx tsx scripts/grant-premium.ts <site id> <label>           # dry run
 *   npx tsx scripts/grant-premium.ts <site id> <label> --apply
 *
 * The label says why (e.g. why-cancelled). It is stored on the subscription as
 * metadata.grant. --price <id> is for Stripe sandboxes where the yearly price
 * in the code does not exist: pass the one from the env.
 *
 * Steps and what to check afterwards: docs/agents/free-premium.md.
 */

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type Stripe from 'stripe';
import { env } from '@/env.mjs';
import {
  isCoveringAccountStatus,
  isFreeGrant,
  isLiveSiteStatus,
  isManualSite,
  premiumPriceId,
  stripeMode,
} from '@/lib/account-plans';
import { LINK_LIFETIME_S } from '@/lib/checkout';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import { FLOWERSHOW_PLATFORM, stripe } from '@/lib/stripe';
import prisma from '@/server/db';

const COUPON_ID = 'flowershow-granted-premium';

// A paid subscription that is running out is taken over only this close to
// its end: the days left on it are dropped, and they were paid for.
const TAKEOVER_DAYS = 31;

const day = (date: Date) => date.toISOString().slice(0, 10);
const fromStripe = (seconds: number) => new Date(seconds * 1000);

// Once only: with a lasting coupon, an owner who reactivates would keep
// Premium for free.
async function ensureCoupon(): Promise<void> {
  let coupon: Stripe.Coupon;
  try {
    coupon = await stripe.coupons.retrieve(COUPON_ID);
  } catch (error) {
    if ((error as { code?: string }).code !== 'resource_missing') throw error;
    coupon = await stripe.coupons.create({
      id: COUPON_ID,
      name: 'Premium granted by Flowershow',
      percent_off: 100,
      duration: 'once',
    });
  }
  if (coupon.percent_off !== 100 || coupon.duration !== 'once') {
    throw new Error(`Coupon ${COUPON_ID} is not 100% off, once`);
  }
}

// A checkout link opened before the grant could still be paid, and the webhook
// could not record it: the site has a subscription by then.
async function expireOpenCheckouts(siteId: string): Promise<void> {
  const since = Math.floor(Date.now() / 1000) - LINK_LIFETIME_S - 60;
  for await (const session of stripe.checkout.sessions.list({
    created: { gte: since },
    status: 'open',
    limit: 100,
  })) {
    if (session.metadata?.siteId === siteId) {
      await stripe.checkout.sessions.expire(session.id);
    }
  }
}

export type GrantOptions = {
  siteId: string;
  label: string;
  priceId: string;
  apply: boolean;
};

/**
 * Grant one site. Returns false, having printed why, when the site cannot be
 * granted; throws when Stripe or the database fails.
 */
export async function grantPremium(
  { siteId, label, priceId, apply }: GrantOptions,
  now = Date.now(),
): Promise<boolean> {
  const refuse = (why: string) => {
    console.log(`Not granted: ${why}`);
    return false;
  };

  // A year, so the grant always outlasts a paid subscription it takes over.
  if (
    priceId !== premiumPriceId('year') &&
    priceId !== premiumPriceId('year', false)
  ) {
    return refuse(`${priceId} is not a yearly Premium price`);
  }
  const site = await prisma.site.findUnique({
    where: { id: siteId },
    select: {
      id: true,
      projectName: true,
      userId: true,
      plan: true,
      planSource: true,
      isTemporary: true,
      subscription: { select: { status: true, stripeSubscriptionId: true } },
      user: {
        select: {
          email: true,
          name: true,
          accountPlanGrant: true,
          accountSubscription: { select: { status: true } },
        },
      },
    },
  });
  if (!site || site.isTemporary) return refuse(`no site ${siteId}`);
  const { user, subscription: old } = site;
  if (!user.email) return refuse('its owner has no email');
  console.log(
    `Site "${site.projectName}" of ${user.email}, now ${site.plan}/${site.planSource ?? '-'}`,
  );

  // The site is Premium through the plan already, and a per-site
  // subscription would be folded into it.
  if (
    user.accountPlanGrant ||
    (user.accountSubscription &&
      isCoveringAccountStatus(user.accountSubscription.status))
  ) {
    return refuse('its owner has an account plan');
  }

  // What Stripe says about the site's subscription, not the row: the row can
  // be behind, and it is about to be replaced.
  let paid: Stripe.Subscription | null = null;
  if (old && isLiveSiteStatus(old.status)) {
    const current = await stripe.subscriptions.retrieve(
      old.stripeSubscriptionId,
    );
    const ends = fromStripe(current.current_period_end);
    if (isLiveSiteStatus(current.status)) {
      if (isFreeGrant(current)) {
        // A run that stopped after writing the row left the plan behind.
        if (apply) await reconcileUserSitePlans(site.userId);
        return refuse(
          `already granted (${current.metadata.grant}) until ${day(ends)}`,
        );
      }
      if (!current.cancel_at_period_end) {
        return refuse(
          `it has a ${current.status} subscription that is not ending`,
        );
      }
      if (ends.getTime() - now > TAKEOVER_DAYS * 86_400_000) {
        return refuse(
          `its paid subscription runs until ${day(ends)}: grant it in the last ${TAKEOVER_DAYS} days before that, so paid time is not lost`,
        );
      }
      console.log(
        `Takes over from a paid subscription that runs until ${day(ends)}: the paid days left are dropped and ${current.id} is cancelled in Stripe`,
      );
      paid = current;
    }
  }
  if (isManualSite(site)) {
    console.log(
      'Is a manual grant: handed over, so it ends when the subscription ends',
    );
  }
  if (!apply) {
    console.log('Would be granted (dry run, nothing written)');
    return true;
  }

  await ensureCoupon();
  // The keys make a rerun after a crash return the same customer and
  // subscription, for as long as Stripe keeps them (24 hours).
  const customer = await stripe.customers.create(
    {
      email: user.email,
      name: user.name ?? undefined,
      metadata: { platform: FLOWERSHOW_PLATFORM, userId: site.userId },
    },
    { idempotencyKey: `grant-customer:${site.id}:${label}` },
  );
  const { id } = await stripe.subscriptions.create(
    {
      customer: customer.id,
      items: [{ price: priceId }],
      discounts: [{ coupon: COUPON_ID }],
      cancel_at_period_end: true,
      description: `Flowershow Premium for the site "${site.projectName}"`,
      metadata: {
        platform: FLOWERSHOW_PLATFORM,
        siteId: site.id,
        userId: site.userId,
        grant: label,
      },
    },
    { idempotencyKey: `grant-subscription:${site.id}:${label}` },
  );
  console.log(`Stripe subscription ${id}`);

  // Read it back: a repeated call returns the first answer, which may be old.
  const subscription = await stripe.subscriptions.retrieve(id, {
    expand: ['latest_invoice'],
  });
  const invoice = subscription.latest_invoice as Stripe.Invoice | null;
  const item = subscription.items.data[0];
  if (subscription.status === 'canceled') {
    throw new Error(
      `${id} was made by an earlier run and has been cancelled since: site not changed. To grant again, use another label.`,
    );
  }
  if (
    subscription.status !== 'active' ||
    !subscription.cancel_at_period_end ||
    invoice?.total !== 0 ||
    !item?.price.recurring
  ) {
    throw new Error(
      `${id} is ${subscription.status}, ${subscription.cancel_at_period_end ? 'ending' : 'not ending'}, first invoice ${invoice?.total}: site not changed. Cancel it in Stripe.`,
    );
  }

  const until = fromStripe(subscription.current_period_end);
  // Only the row that was read is replaced: one written since (a checkout
  // paid a moment ago) makes the create fail, and nothing changes.
  await prisma.$transaction([
    ...(old
      ? [
          prisma.subscription.deleteMany({
            where: {
              siteId: site.id,
              stripeSubscriptionId: old.stripeSubscriptionId,
            },
          }),
        ]
      : []),
    prisma.subscription.create({
      data: {
        siteId: site.id,
        stripeCustomerId: customer.id,
        stripeSubscriptionId: id,
        stripePriceId: item.price.id,
        status: subscription.status,
        interval: item.price.recurring.interval,
        currentPeriodStart: fromStripe(subscription.current_period_start),
        currentPeriodEnd: until,
        cancelAtPeriodEnd: true,
      },
    }),
    // The reconciler never ends a manual grant; with SITE the row decides.
    ...(isManualSite(site)
      ? [
          prisma.site.updateMany({
            where: {
              id: site.id,
              plan: site.plan,
              planSource: site.planSource,
            },
            data: { planSource: 'SITE' },
          }),
        ]
      : []),
  ]);
  await reconcileUserSitePlans(site.userId);

  // Its row is gone, so the webhook ignores this. Left running it could be
  // reactivated and charge its card with nothing to record it.
  if (paid) await stripe.subscriptions.cancel(paid.id, { prorate: false });
  await expireOpenCheckouts(site.id);

  const after = await prisma.site.findUnique({
    where: { id: site.id },
    select: { plan: true, planSource: true },
  });
  if (after?.plan !== 'PREMIUM') {
    throw new Error(
      `The subscription is recorded but the site is ${after?.plan}: run the same command again.`,
    );
  }
  console.log(
    `Granted: now ${after.plan}/${after.planSource ?? '-'}, free until ${day(until)}`,
  );
  return true;
}

export function parseArgs(argv: string[]): GrantOptions {
  const args = [...argv];
  const priceAt = args.indexOf('--price');
  const priceId =
    priceAt === -1 ? premiumPriceId('year') : args.splice(priceAt, 2)[1];
  const apply = args.includes('--apply');
  const [siteId, label, ...rest] = args.filter((arg) => arg !== '--apply');
  if (
    !siteId ||
    !priceId ||
    !label ||
    // No leading dash: a mistyped flag must not become the label.
    !/^[a-z0-9][a-z0-9-]{0,39}$/.test(label) ||
    rest.length > 0
  ) {
    throw new Error(
      'Usage: grant-premium.ts <site id> <label, e.g. why-cancelled> [--price <id>] [--apply]',
    );
  }
  return { siteId, label, priceId, apply };
}

/**
 * Why --apply must not run against this database, or null. On production it
 * needs the live Stripe key (a test subscription would never send its end to
 * the production webhook, and Premium would never end) and Vercel access
 * (reconciling the owner's sites can take a custom domain off another of
 * them). A local database is for trying it out against a Stripe sandbox.
 */
export function applyBlocked(databaseHost: string): string | null {
  if (databaseHost === 'localhost' || databaseHost === '127.0.0.1') return null;
  if (stripeMode() !== 'live') {
    return '--apply on a database that is not local needs the live Stripe key';
  }
  if (
    env.NEXT_PUBLIC_VERCEL_ENV !== 'production' ||
    !env.PROJECT_ID_VERCEL ||
    !env.AUTH_BEARER_TOKEN
  ) {
    return '--apply needs NEXT_PUBLIC_VERCEL_ENV=production, PROJECT_ID_VERCEL and AUTH_BEARER_TOKEN';
  }
  return null;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const host = new URL(process.env.POSTGRES_PRISMA_URL ?? '').hostname;
  const blocked = options.apply ? applyBlocked(host) : null;
  if (blocked) throw new Error(blocked);

  console.log(`Stripe ${stripeMode()} mode, database ${host}`);
  if (!(await grantPremium(options))) process.exitCode = 1;
}

// Real paths on both sides: started through a symlink, a plain comparison
// would skip main() and exit 0 having done nothing.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
