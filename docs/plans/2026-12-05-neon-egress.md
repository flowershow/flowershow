# Neon egress: root cause and fix (flowershow-9pyw)

Status lives in bead `flowershow-9pyw`. This is a dated snapshot.

## Problem

The production Neon database (`flowershow-cloud`, ~0.75 GB stored) sent 6.5 TB over the network in Nov 2026 (Feb: 1.2 TB, Jul→Aug: 1.5 → 3.1 TB, Nov: 6.5 TB; early Dec ~150 GB/day). Transfer was ~$605 of the ~$683 Neon bill. Vercel function duration for `flowershow-cloud-new` rose over the same months.

## Root cause (from code; production numbers not yet checked)

The app reads whole `Site` rows on every public page view, and each row can carry a large dead JSONB column.

1. **`Site.tree` is a large dead column.** It held the full recursive GitHub tree for every GitHub-synced site (path, mode, type, sha, size and API url per file: ~200 bytes a file, so ~200 KB for a 1,000-file repo and several MB for big repos). Syncs wrote it from 2024 until June 2026 (`14c5a623`, `f621b4bb`). Nothing reads it now, but the data is still there, and Prisma returns it on any `Site` query without a `select`.
2. **Since 30 Jul 2026 those full-row reads run on every request.** The password-gate security fix `ce181c1a` (GHSA-4jv3-mqrp-2qww) moved the `site.findUnique({ include: { user: true } })` lookups in the public tRPC read procedures *out of* `unstable_cache`, so the access check runs per request. That was correct for security, but the lookup still selected the whole row. A page render calls about 6–8 of these procedures (`getAllBlobPaths` twice, `getPermalinksMapping`, `getSiteTree`, `getCustomStylesheet`, `getSiteChromeFile`, plus `getAuthors`, `getListComponentItems` or `getChangelogEntries` on some pages). This matches the step in the data: transfer doubled from July to August. Since then it has grown with traffic, mostly crawlers.
3. **The root `/sitemap.xml` (`app/sitemap.ts`) reads every `Site` row in full,** `tree` included, with `noStore()`, on every hit to the marketing domain's sitemap. That is close to the whole table per crawler hit.

### Culprits ranked by estimated bytes

| # | Culprit | Rough bytes | Fix in this PR |
|---|---|---|---|
| 1 | Public tRPC read procedures load full `Site` rows (with `tree` and `configJson`) uncached on every page render, 6–8 times per view | 1–10 MB per view for a site with a stored tree; ~150 GB/day is ~75k such views a day | `select: siteGateSelect` (access fields + host fields only) |
| 2 | Legacy `tree` data still stored on old GitHub sites, returned by every full-row read anywhere (RSS, sitemap, OG image, Stripe, admin) | multiplies every full-row read | migration sets `tree = NULL` |
| 3 | `app/sitemap.ts` reads the whole `Site` table per `/sitemap.xml` hit | up to the size of all trees per hit | select only URL fields |
| 4 | `getBlobContent` cache fill loads `blob.site` in full | once per page per 60 s | select `path, sha, siteId` |
| 5 | 60 s `unstable_cache` TTL on site-wide blob scans (`getSiteTree` reads every page's frontmatter) | per active site per minute; small next to 1–3 | not changed (see follow-ups) |
| 6 | Middleware `fetchSite` per request | small row, ~0.5 KB | not changed |

The `tree` sizes are a hypothesis, not a measurement. The per-view figure is hard to square with a 0.75 GB database unless a few big, busy sites hold most of the tree data. The read-only checks below will confirm it or rule it out. If they rule it out, the next suspect is culprit 5: the blob scans that `unstable_cache` re-runs every 60 s, multiplied across Vercel regions and instances.

## Fix (PR on branch `claude/fix-neon-egress-99dcc1`)

- `lib/site-access.ts`: new `siteGateSelect` (id, privacyMode, tokenVersion, userId, customDomain, subdomain, projectName, user.username).
- `server/api/routers/site.ts`: every public read procedure's per-request `Site` lookup uses `siteGateSelect` or `siteAccessSelect` instead of `include: { user: true }` or no select. `getBlobContent` no longer loads `blob.site`.
- `app/sitemap.ts` selects only URL fields; site logout selects `id, customDomain`.
- Migration `20261205120000_clear_legacy_site_tree`: `UPDATE "Site" SET "tree" = NULL`. This is safe during rollout because old instances still running treat `NULL` as normal. The column drop is a follow-up, once no deployed code selects it.
- Regression test: each public read procedure must use a narrow `select` and never load `tree`, `configJson` or `accessPasswordHash` from `Site`. All 11 cases fail on the old code.

## How to check the result

1. **Before merging:** take a Neon branch or snapshot, because clearing `tree` cannot be undone. Then run this read-only query (needs Rufus's OK on prod):
   ```sql
   SELECT count(*) FILTER (WHERE tree IS NOT NULL)            AS sites_with_tree,
          pg_size_pretty(sum(octet_length(tree::text)))         AS tree_total,
          pg_size_pretty(max(octet_length(tree::text)))         AS tree_max
   FROM "Site";
   ```
   If `tree_total` is in the hundreds of MB, culprits 1–3 explain most of the egress. Neon `pg_stat_statements` (top queries by rows and total time) should show the `Site` lookups by id near the top.
2. **After deploy:** Neon console → `flowershow-cloud` → Usage → daily network transfer. It should drop from ~150 GB a day towards ~40 GB a day within a few days. Vercel function duration for `flowershow-cloud-new` should fall too.

## Follow-ups (beads)

- `flowershow-9s1f`: drop the `Site.tree` column once this deploy has been live for a while (two-phase, so old instances don't break).
- `flowershow-7spw`: have the worker revalidate a site's cache tags after it processes a sync. Then the 60 s `unstable_cache` TTLs can rise to hours, cutting the per-minute blob rescans (culprit 5).
- Narrow the remaining full-row reads in the OG image route (`include: { user: true }`, hit per crawler per page), the per-site RSS, sitemap and llms routes, and the uncached `getConfig` read (up to 4 per render). These are cheap once `tree` is null.
