/**
 * End free Premium that was given to a site by hand for a limited time.
 *
 * A MANUAL grant has no end date. This reads a private list of granted sites
 * (one "<site id><tab><YYYY-MM-DD>" per line, # for comments) and puts each
 * site whose date has passed back on whatever its owner pays for. Ended lines
 * are commented out in the file, so a later grant made by hand to the same site
 * is left alone. No email is sent.
 *
 * A site listed more than once, in one list or several, ends on its earliest
 * date: keep one line per site across all lists.
 *
 * USAGE (from apps/flowershow, with production env vars set):
 *
 *   npx tsx scripts/end-manual-grants.ts <list.tsv>           # dry run
 *   npx tsx scripts/end-manual-grants.ts <list.tsv> --apply
 *
 * The lists hold customer data: keep them out of this repo. Lists in use:
 * - the 3 months promised to customers who cancelled before the cancel bonus
 *   was removed (bead flowershow-4cx6). Drop User.cancelBonusGrantedAt once
 *   every line of it has ended.
 * - the free year given for telling us why they cancelled (bead
 *   flowershow-16b7).
 * Delete this script once every line of every list has ended.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { env } from '@/env.mjs';
import { isManualSite } from '@/lib/account-plans';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import prisma from '@/server/db';

// Cancel-bonus dates can be up to 3 days before the ones customers were
// emailed. Every grant gets the same grace.
const GRACE_MS = 4 * 24 * 60 * 60 * 1000;

function parseLine(line: string): { id: string; until: Date } | null {
  if (!line.trim() || line.startsWith('#')) return null;
  const [, id, date] = /^(\w+)\t(\d{4}-\d{2}-\d{2})$/.exec(line.trim()) ?? [];
  const until = new Date(date ?? '');
  if (!id || Number.isNaN(until.getTime())) {
    throw new Error(`Bad line in the list: ${line}`);
  }
  return { id, until };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const path = args.find((arg) => !arg.startsWith('--'));
  if (!path) throw new Error('Pass the path of the list of granted sites');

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

  const lines = readFileSync(path, 'utf8').split('\n');
  const grants = lines.map(parseLine);
  const now = Date.now();

  const target = new URL(process.env.POSTGRES_PRISMA_URL ?? '').hostname;
  console.log(
    `Database ${target}${apply ? '' : ' (dry run, nothing written)'}`,
  );

  for (const [i, grant] of grants.entries()) {
    if (!grant) continue;
    const { id, until } = grant;
    const site = await prisma.site.findUnique({
      where: { id },
      select: { userId: true, plan: true, planSource: true },
    });

    let action = 'not due yet';
    if (!site) {
      action = 'site not found';
    } else if (until.getTime() + GRACE_MS <= now) {
      action = 'end';
      if (apply) {
        // The reconciler never touches MANUAL; with SITE it decides the plan.
        if (isManualSite(site)) {
          await prisma.site.updateMany({
            where: { id, plan: site.plan, planSource: site.planSource },
            data: { planSource: 'SITE' },
          });
        }
        await reconcileUserSitePlans(site.userId);
        const after = await prisma.site.findUnique({
          where: { id },
          select: { plan: true, planSource: true },
        });
        action = `ended, now ${after?.plan}/${after?.planSource ?? '-'}`;
        lines[i] = `# ended ${lines[i]}`;
        writeFileSync(path, lines.join('\n'));
      }
    }

    console.log(
      `${id}  until ${until.toISOString().slice(0, 10)}  ${site ? `${site.plan}/${site.planSource ?? '-'}` : '-'}  ${action}`,
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
