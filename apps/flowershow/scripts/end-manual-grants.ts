/**
 * End free Premium that was given to a site by hand for a limited time.
 *
 * A manual grant with an end date (Site.manualGrantEndsAt; the grant statement
 * is in prisma/schema.prisma) does not end by itself. This lists every site
 * with an end date and puts each one whose date has passed back on whatever
 * its owner pays for. A site that becomes Free loses its custom domain. No
 * email is sent.
 *
 * USAGE (from apps/flowershow, with production env vars set):
 *
 *   npx tsx scripts/end-manual-grants.ts           # dry run
 *   npx tsx scripts/end-manual-grants.ts --apply
 *
 * Grants in use: the 3 months promised to customers who cancelled before the
 * cancel bonus was removed (bead flowershow-4cx6), and the free year given for
 * telling us why they cancelled (bead flowershow-16b7).
 */

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plan, PlanSource } from '@prisma/client';
import { env } from '@/env.mjs';
import { isManualSite } from '@/lib/account-plans';
import { flushLogs } from '@/lib/otel-logger';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import prisma from '@/server/db';

// A grant ends some days after its date, never before the day its owner was
// shown is over: the stored time is the start of that day, in UTC.
const GRACE_MS = 4 * 24 * 60 * 60 * 1000;

type DatedSite = {
  id: string;
  userId: string;
  plan: Plan;
  planSource: PlanSource | null;
  manualGrantEndsAt: Date;
};

/**
 * End one grant, as read. The date is cleared last, so a run that fails
 * halfway leaves the site listed and the next run finishes its plan (a custom
 * domain already gone from the database is not retried on Vercel). A grant
 * whose date changed before the first write is left alone, and so is a site
 * granted again by hand while it was being ended.
 */
export async function endGrant(site: DatedSite): Promise<string> {
  const { id, manualGrantEndsAt } = site;
  // The reconciler never touches MANUAL; with SITE it decides the plan.
  if (isManualSite(site)) {
    const { count } = await prisma.site.updateMany({
      where: {
        id,
        plan: site.plan,
        planSource: site.planSource,
        manualGrantEndsAt,
      },
      data: { planSource: 'SITE' },
    });
    if (count === 0) return 'changed since it was read, skipped';
  }
  await reconcileUserSitePlans(site.userId);
  const after = await prisma.site.findUnique({
    where: { id },
    select: { plan: true, planSource: true },
  });
  if (!after) return 'deleted meanwhile';
  // The date stays, so the site is listed again until someone decides.
  if (isManualSite(after)) {
    return 'granted again meanwhile, not ended: set its date or clear it';
  }
  const { count } = await prisma.site.updateMany({
    where: { id, manualGrantEndsAt },
    data: { manualGrantEndsAt: null },
  });
  const ended = `ended, now ${after.plan}/${after.planSource ?? '-'}`;
  return count === 1
    ? ended
    : `${ended}, but its date changed meanwhile: check the site`;
}

/** List every dated site and, with `apply`, end the ones past the grace. */
export async function run(apply: boolean, now = Date.now()): Promise<void> {
  // Every dated site, manual or not: a date left on a site that is no longer
  // a grant (a run that failed halfway) is finished and cleared the same way.
  // Not temporary sites: the reconciler never looks at them.
  const sites = await prisma.site.findMany({
    where: { manualGrantEndsAt: { not: null }, isTemporary: false },
    select: {
      id: true,
      userId: true,
      plan: true,
      planSource: true,
      manualGrantEndsAt: true,
      customDomain: true,
    },
    orderBy: { manualGrantEndsAt: 'asc' },
  });
  if (sites.length === 0) console.log('No site has a grant end date.');
  // A grant that was meant to end but got no date is not in the list above.
  const undated = await prisma.site.count({
    where: {
      plan: 'PREMIUM',
      OR: [{ planSource: 'MANUAL' }, { planSource: null }],
      manualGrantEndsAt: null,
      isTemporary: false,
    },
  });
  console.log(`Manual grants with no end date (they never end): ${undated}`);

  for (const site of sites) {
    const { manualGrantEndsAt } = site;
    if (!manualGrantEndsAt) continue;

    let action = 'not due yet';
    if (manualGrantEndsAt.getTime() <= now - GRACE_MS) {
      action = 'end';
      if (apply) {
        try {
          action = await endGrant({ ...site, manualGrantEndsAt });
        } catch (error) {
          // One site must not stop the ones after it.
          action = `FAILED: ${error instanceof Error ? error.message : String(error)}`;
          process.exitCode = 1;
        }
      }
    }
    // A Free site loses this domain; a failed removal on Vercel is only
    // logged, so the domain is named here for a check by eye.
    const domain = site.customDomain ? `  ${site.customDomain}` : '';
    console.log(
      `${site.id}  until ${manualGrantEndsAt.toISOString().slice(0, 10)}  ${site.plan}/${site.planSource ?? '-'}${domain}  ${action}`,
    );
  }
}

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--apply');
  if (unknown.length > 0) {
    // The script used to take a list file and end only the sites in it.
    throw new Error(
      `Unknown argument ${unknown.join(' ')}: the only one is --apply`,
    );
  }
  const apply = args.includes('--apply');

  // Without these the site loses its custom domain but Vercel keeps it.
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
  console.log(
    `Database ${target}${apply ? '' : ' (dry run, nothing written)'}`,
  );
  await run(apply);
}

// Real paths on both sides: run through a symlink, a plain comparison would
// skip main() and exit 0 having done nothing.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
) {
  main()
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    })
    // A failed Vercel domain removal is only logged: send the log before exit.
    .finally(() => flushLogs())
    .finally(() => prisma.$disconnect());
}
