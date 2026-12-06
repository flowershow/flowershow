/**
 * Reconcile the r2.flowershow.app gate's restricted-site markers with the database
 *
 * The gate Worker (apps/r2-gate-worker) 404s `<siteId>/main/*` for every site id
 * that has a marker object `_restricted/<siteId>` in the bucket. The app writes
 * that marker when password protection changes; this script makes the markers
 * match the database: every site whose privacyMode is not PUBLIC gets a marker,
 * and every marker of a site that exists and is public is removed. Markers of deleted sites are left in place (fail closed). Run it once
 * to seed the markers before the Worker goes live, and any time they may have
 * drifted.
 *
 * Prefer a quiet period: sites toggled while it runs can be added or removed
 * from a stale snapshot. Before each delete the script re-reads that site and
 * skips it if it is now restricted; re-run to confirm a clean result.
 *
 * USAGE:
 *
 *   npx tsx scripts/sync-restricted-site-markers.ts [--dry-run]
 *
 * REQUIREMENTS:
 *   - Run from the flowershow directory, with the same .env as the other
 *     scripts: database (POSTGRES_PRISMA_URL, POSTGRES_URL_NON_POOLING) and the
 *     S3 settings the app already uses (S3_ENDPOINT, S3_ACCESS_KEY_ID,
 *     S3_SECRET_ACCESS_KEY, S3_BUCKET_NAME, S3_REGION).
 */

import { PrismaClient } from '@prisma/client';
import {
  listRestrictedSiteIds,
  setSiteRestricted,
} from '../lib/restricted-site-markers';

const dryRun = process.argv.includes('--dry-run');
const prisma = new PrismaClient();

async function main() {
  const sites = await prisma.site.findMany({
    where: { privacyMode: { not: 'PUBLIC' } },
    select: { id: true },
  });
  const restricted = new Set(sites.map((s) => s.id));
  const marked = new Set(await listRestrictedSiteIds());

  const toAdd = [...restricted].filter((id) => !marked.has(id));
  const toRemove = [...marked].filter((id) => !restricted.has(id));

  let skipped = 0;
  for (const id of toAdd) {
    console.log(`${dryRun ? 'would add' : 'add'} ${id}`);
    if (!dryRun) await setSiteRestricted(id, true);
  }
  for (const id of toRemove) {
    // Only remove the marker of a site that exists and is PUBLIC. Markers of
    // deleted sites are left in place (fail closed), and a site restricted
    // since the snapshot keeps its marker.
    const now = await prisma.site.findUnique({
      where: { id },
      select: { privacyMode: true },
    });
    if (!now) {
      console.log(`skip ${id} (no such site; marker left in place)`);
      skipped++;
      continue;
    }
    if (now.privacyMode !== 'PUBLIC') {
      console.log(`skip ${id} (restricted since the snapshot)`);
      skipped++;
      continue;
    }
    console.log(`${dryRun ? 'would remove' : 'remove'} ${id}`);
    if (!dryRun) await setSiteRestricted(id, false);
  }

  console.log(
    `restricted in db: ${restricted.size}, marked: ${marked.size}, added: ${toAdd.length}, removed: ${toRemove.length - skipped}${dryRun ? ' (dry run)' : ''}`,
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
