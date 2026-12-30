/**
 * Give a site Premium for free for one period of a Premium price (a year by
 * default), as a Stripe subscription that ends by itself.
 *
 * The subscription is free through a coupon that applies once, belongs to a
 * new Stripe customer with no card, and is set to end at its period end, so it
 * can never charge anyone. When Stripe ends it the webhook takes the site back
 * to whatever its owner pays for, as for any subscription. The owner can keep
 * Premium from the billing portal: un-cancel and add a card.
 *
 * USAGE (from apps/flowershow, with production env vars set):
 *
 *   npx tsx scripts/grant-premium.ts <site id> <label>           # dry run
 *   npx tsx scripts/grant-premium.ts <site id> <label> --apply
 *
 * The label says why (e.g. why-cancelled). It is stored on the subscription as
 * metadata.grant: filter on it to leave these out of subscriber and churn
 * counts. --price <id> grants one period of another Premium price.
 *
 * Steps and what to check afterwards: docs/agents/free-premium.md.
 */

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type Stripe from 'stripe';
import { env } from '@/env.mjs';
import {
  isCoveringAccountStatus,
  isLiveSiteStatus,
  isManualSite,
  premiumPriceId,
  premiumPriceIds,
  stripeMode,
} from '@/lib/account-plans';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import { FLOWERSHOW_PLATFORM, stripe } from '@/lib/stripe';
import prisma from '@/server/db';

const COUPON_ID = 'flowershow-granted-premium';

const day = (date: Date) => date.toISOString().slice(0, 10);

// Once only: with a lasting coupon, an owner who un-cancels would keep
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
export async function grantPremium({
  siteId,
  label,
  priceId,
  apply,
}: GrantOptions): Promise<boolean> {
  const refuse = (why: string) => {
    console.log(`Not granted: ${why}`);
    return false;
  };

  if (!premiumPriceIds().has(priceId)) {
    return refuse(`${priceId} is not a Premium price`);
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
      subscription: {
        select: {
          status: true,
          cancelAtPeriodEnd: true,
          currentPeriodEnd: true,
          stripeSubscriptionId: true,
        },
      },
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

  if (old && isLiveSiteStatus(old.status)) {
    if (!old.cancelAtPeriodEnd) {
      return refuse(`it has a ${old.status} subscription that is not ending`);
    }
    const { metadata } = await stripe.subscriptions.retrieve(
      old.stripeSubscriptionId,
    );
    if (metadata.grant) {
      return refuse(
        `already granted (${metadata.grant}) until ${day(old.currentPeriodEnd)}`,
      );
    }
    console.log(
      `Takes over from a paid subscription that runs until ${day(old.currentPeriodEnd)}: ${old.stripeSubscriptionId} is left to run out in Stripe`,
    );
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

  const until = new Date(subscription.current_period_end * 1000);
  await prisma.$transaction([
    prisma.subscription.deleteMany({ where: { siteId: site.id } }),
    prisma.subscription.create({
      data: {
        siteId: site.id,
        stripeCustomerId: customer.id,
        stripeSubscriptionId: id,
        stripePriceId: item.price.id,
        status: subscription.status,
        interval: item.price.recurring.interval,
        currentPeriodStart: new Date(subscription.current_period_start * 1000),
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

  const after = await prisma.site.findUnique({
    where: { id: site.id },
    select: { plan: true, planSource: true },
  });
  console.log(
    `Granted: now ${after?.plan}/${after?.planSource ?? '-'}, free until ${day(until)}`,
  );
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  const priceAt = args.indexOf('--price');
  const priceId =
    priceAt === -1 ? premiumPriceId('year') : args.splice(priceAt, 2)[1];
  const [siteId, label, ...rest] = args.filter((arg) => arg !== '--apply');
  const apply = args.includes('--apply');
  if (
    !siteId ||
    !priceId ||
    !label ||
    !/^[a-z0-9-]{1,40}$/.test(label) ||
    rest.length > 0
  ) {
    throw new Error(
      'Usage: grant-premium.ts <site id> <label, e.g. why-cancelled> [--price <id>] [--apply]',
    );
  }

  // Reconciling the owner's sites can take a custom domain off another of
  // them; without these Vercel would keep it.
  if (
    apply &&
    !(
      env.NEXT_PUBLIC_VERCEL_ENV === 'production' &&
      env.PROJECT_ID_VERCEL &&
      env.AUTH_BEARER_TOKEN
    )
  ) {
    throw new Error(
      '--apply needs NEXT_PUBLIC_VERCEL_ENV=production, PROJECT_ID_VERCEL and AUTH_BEARER_TOKEN',
    );
  }

  const target = new URL(process.env.POSTGRES_PRISMA_URL ?? '').hostname;
  console.log(`Stripe ${stripeMode()} mode, database ${target}`);
  if (!(await grantPremium({ siteId, label, priceId, apply }))) {
    process.exitCode = 1;
  }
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
