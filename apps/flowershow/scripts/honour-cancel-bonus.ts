/**
 * Give the 3 free months to customers who were promised them when they
 * cancelled, before the cancel bonus was removed (bead flowershow-4cx6).
 *
 * Until the promised date the site is Premium with source MANUAL, which
 * survives the end of the Stripe subscription. MANUAL has no end date, so run
 * this again after a promised date: it then puts the site back on whatever the
 * owner pays for. Running it twice changes nothing. No email is sent.
 *
 * USAGE (from apps/flowershow, with production env vars set; ending a grant
 * also needs NEXT_PUBLIC_VERCEL_ENV=production to release custom domains):
 *
 *   npx tsx scripts/honour-cancel-bonus.ts           # dry run, writes nothing
 *   npx tsx scripts/honour-cancel-bonus.ts --apply
 *
 * Delete it, and drop User.cancelBonusGrantedAt, after the last date has passed.
 */

import { isManualSite } from '@/lib/account-plans';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import prisma from '@/server/db';

const apply = process.argv.includes('--apply');
const DAY_MS = 24 * 60 * 60 * 1000;

function addMonths(date: Date, months: number): Date {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

async function main() {
  const now = new Date();
  const cancelled = await prisma.subscription.findMany({
    where: {
      OR: [{ status: 'canceled' }, { cancelAtPeriodEnd: true }],
      site: { user: { cancelBonusGrantedAt: { not: null } } },
    },
    select: {
      interval: true,
      currentPeriodStart: true,
      site: {
        select: {
          id: true,
          userId: true,
          plan: true,
          planSource: true,
          user: { select: { cancelBonusGrantedAt: true } },
        },
      },
    },
    orderBy: { currentPeriodStart: 'asc' },
  });

  const target = new URL(process.env.POSTGRES_PRISMA_URL ?? '').hostname;
  console.log(
    `Database ${target}${apply ? '' : ' (dry run, nothing written)'}`,
  );

  for (const { interval, currentPeriodStart, site } of cancelled) {
    // Not the stored period end: later Stripe events may have overwritten it.
    const paidUntil = addMonths(
      currentPeriodStart,
      interval === 'year' ? 12 : 1,
    );
    const promisedAt = site.user.cancelBonusGrantedAt!;
    // The promise was made for the subscription cancelled in that period.
    if (
      promisedAt < currentPeriodStart ||
      promisedAt.getTime() >= paidUntil.getTime() + DAY_MS
    ) {
      continue;
    }

    const until = addMonths(paidUntil, 3);
    const manual = isManualSite(site);
    let action = 'nothing to do';

    if (until > now && !manual && site.planSource !== 'ACCOUNT') {
      action = 'grant';
      if (apply) {
        const { count } = await prisma.site.updateMany({
          where: { id: site.id, plan: site.plan, planSource: site.planSource },
          data: { plan: 'PREMIUM', planSource: 'MANUAL' },
        });
        if (count === 0) action = 'skipped: changed meanwhile, run again';
      }
    } else if (until <= now && site.plan === 'PREMIUM') {
      action = manual ? 'end' : 'recheck';
      if (apply) {
        // The reconciler never touches MANUAL; with SITE it decides the plan.
        await prisma.site.updateMany({
          where: { id: site.id, plan: 'PREMIUM', planSource: site.planSource },
          data: { planSource: 'SITE' },
        });
        await reconcileUserSitePlans(site.userId);
      }
    }

    console.log(
      `${site.id}  until ${until.toISOString().slice(0, 10)}  ${site.plan}/${site.planSource ?? '-'}  ${action}`,
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
