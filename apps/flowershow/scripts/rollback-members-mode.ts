/**
 * FALLBACK for a Vercel instant rollback of private sites PR 2b only.
 *
 * An instant rollback brings back the old build artifact, whose Prisma client
 * rejects a site row whose privacy_mode is MEMBERS. This script turns every
 * MEMBERS site into a PASSWORD site with no password (access_password_hash
 * NULL) and bumps token_version, so existing cookies stop working. Those sites
 * stay closed (the login route answers 400 `Invalid site` without a hash) until
 * each owner sets a password or makes the site public. The R2 restricted-site
 * marker is left in place.
 *
 * Do NOT use this for the normal rollback: that keeps the MEMBERS enum value
 * and reverts everything else, and needs no script. See the "Rollback" section
 * of docs/plans/2026-12-07-private-sites-pr2-invited-readers-plan.md.
 *
 * USAGE (from the flowershow directory, with the usual .env):
 *
 *   npx tsx scripts/rollback-members-mode.ts           # dry run, writes nothing
 *   npx tsx scripts/rollback-members-mode.ts --apply   # runs the UPDATE
 *
 * Both modes print { id, projectName, owner email } for each MEMBERS site.
 */

import { PrismaClient } from '@prisma/client';

const apply = process.argv.includes('--apply');
const prisma = new PrismaClient();

async function listMembersSites() {
  const sites = await prisma.site.findMany({
    where: { privacyMode: 'MEMBERS' },
    select: {
      id: true,
      projectName: true,
      user: { select: { email: true } },
    },
    orderBy: { id: 'asc' },
  });
  return sites.map((s) => ({
    id: s.id,
    projectName: s.projectName,
    ownerEmail: s.user.email,
  }));
}

async function main() {
  const sites = await listMembersSites();
  console.log(
    `${sites.length} MEMBERS site(s)${apply ? '' : ' (dry run, nothing written)'}:`,
  );
  for (const s of sites) console.log(JSON.stringify(s));

  if (!apply) {
    console.log(
      'Re-run with --apply to set them to PASSWORD with no password.',
    );
    return;
  }

  const result = await prisma.site.updateMany({
    where: { privacyMode: 'MEMBERS' },
    data: {
      privacyMode: 'PASSWORD',
      accessPasswordHash: null,
      tokenVersion: { increment: 1 },
    },
  });
  console.log(`Updated ${result.count} site(s). Affected sites:`);
  for (const s of sites) console.log(JSON.stringify(s));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
