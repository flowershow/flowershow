/**
 * Reconcile the r2.flowershow.app gate's Workers KV with the database
 *
 * The gate Worker (apps/r2-gate-worker) 404s `<siteId>/main/*` for every site id
 * that is a key in the RESTRICTED_SITES KV namespace. The app writes that key
 * when password protection changes; this script makes KV match the database:
 * every site whose privacyMode is not PUBLIC gets a key, and every key of a
 * site that is public (or deleted) is removed. Run it once to seed KV before
 * the Worker goes live, and any time KV may have drifted.
 *
 * Prefer a quiet period: sites toggled while it runs can be added or removed
 * from a stale snapshot. Before each delete the script re-reads that site and
 * skips it if it is now restricted; re-run to confirm a clean result.
 *
 * USAGE:
 *
 *   npx tsx scripts/sync-restricted-sites-kv.ts [--dry-run]
 *
 * REQUIREMENTS:
 *   - Run from the flowershow directory, with the same .env as the other
 *     scripts: database (POSTGRES_PRISMA_URL, POSTGRES_URL_NON_POOLING) and
 *     CLOUDFLARE_API_TOKEN (Workers KV Storage: Edit). The namespace id is set in
 *     lib/restricted-sites-kv-config.ts. Exits non-zero if KV is not configured.
 */

import { PrismaClient } from '@prisma/client';
import {
  listRestrictedSiteIds,
  RESTRICTED_SITES_KV_NAMESPACE_ID,
  setSiteRestricted,
} from '../lib/restricted-sites-kv';

const dryRun = process.argv.includes('--dry-run');
const prisma = new PrismaClient();

async function main() {
  if (!RESTRICTED_SITES_KV_NAMESPACE_ID || !process.env.CLOUDFLARE_API_TOKEN) {
    console.error(
      'Restricted-sites KV is not configured: set CLOUDFLARE_API_TOKEN and RESTRICTED_SITES_KV_NAMESPACE_ID (lib/restricted-sites-kv-config.ts).',
    );
    process.exit(1);
  }

  const sites = await prisma.site.findMany({
    where: { privacyMode: { not: 'PUBLIC' } },
    select: { id: true },
  });
  const restricted = new Set(sites.map((s) => s.id));
  const inKv = new Set(await listRestrictedSiteIds());

  const toAdd = [...restricted].filter((id) => !inKv.has(id));
  const toRemove = [...inKv].filter((id) => !restricted.has(id));

  let skipped = 0;
  for (const id of toAdd) {
    console.log(`${dryRun ? 'would add' : 'add'} ${id}`);
    if (!dryRun) await setSiteRestricted(id, true);
  }
  for (const id of toRemove) {
    if (!dryRun) {
      // The site may have been restricted since the snapshot: re-check first.
      const now = await prisma.site.findUnique({
        where: { id },
        select: { privacyMode: true },
      });
      if (now && now.privacyMode !== 'PUBLIC') {
        console.log(`skip ${id} (restricted since the snapshot)`);
        skipped++;
        continue;
      }
    }
    console.log(`${dryRun ? 'would remove' : 'remove'} ${id}`);
    if (!dryRun) await setSiteRestricted(id, false);
  }

  console.log(
    `restricted in db: ${restricted.size}, in kv: ${inKv.size}, added: ${toAdd.length}, removed: ${toRemove.length - skipped}${dryRun ? ' (dry run)' : ''}`,
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
