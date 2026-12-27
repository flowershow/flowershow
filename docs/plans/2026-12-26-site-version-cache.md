# Cache site data by version

**Goal.** A publish or settings change shows on the next page view, every time, and page views stop re-reading each site's data from Postgres every minute.

**Today.** About 20 cached reads (site config, file tree, page lookup, listings, tags and so on) use Next's `unstable_cache` with `revalidate: 60`. So every active site is re-read each minute, and a page is up to a minute old when the purge call from the publish worker fails. After 60 seconds the first visitor still gets the old copy while a new one is made.

## Design

A new table holds one random id per site. **Database triggers replace the id whenever that site's cached inputs change.** The app reads the id once per page view and adds it to every cache key. New id, new keys, so old copies are never read again.

- **Random id, not a counter.** If the database is ever restored to an earlier point, a counter would repeat numbers already used as cache keys, and old pages would come back. A random id never repeats, and a restored id correctly matches the content restored with it.
- **Triggers, not app code**, because the app, the publish worker and scripts all write these tables.
- **The purge calls stay.** Every cached read keeps its tags, so the existing `revalidateTag` calls keep working as a second signal.
- **One-hour expiry instead of 60 seconds**, as a repair limit, not as the way changes appear. If some input is ever missed, the copy is remade on the first view after an hour (that one view still gets the old copy, which is how Next's expiry works).
- **Everything a cached read uses from outside goes in its key.** Several read the site's settings or domain first and then use them inside the cached function. If a save lands between the two, old settings would be stored under the new id. With those values in the key, that cannot happen.
- **Every cached read has its own name in the key**, and a test checks that no two match. Today some are told apart only by their source code, which a shared helper would break.
- **The deploy is in the key too**, so new code never reads a copy made by old code.
- **Falls back to today's behaviour** (60 seconds) whenever there is no id: the switch is off, the row or table is missing, or the lookup fails.
- **The access check is never cached.** Each protected read already loads privacy mode and password version fresh before touching the cache; that stays as it is.

### What the cached reads depend on

I read each one. They use only: `Blob`, `Tag`, `Link`, the `Site` row (settings, domain, project name), the owner's `username`, and files in storage. A stored file always gets its `Blob` row written after it, which changes the id. Not used, so no triggers: members, invites, comments, subscriptions, publishes.

## Three PRs

### 1. Worker: retry failed files (`flowershow-ky9t`), no database change

Today a file whose processing fails is marked done and never retried, so its row stays old. Retry after 5, 30 and 120 seconds, unless a retry cannot help; after the last try, mark the file as failed so the publish finishes and purges. Touches `queue-consumer.js`, which no open PR changes.

### 2. Migration only: the table and triggers

Nothing reads the table yet, so it can run in production for a few days before anything depends on it. The SQL is in `apps/flowershow/prisma/migrations/20261227120000_site_version/migration.sql`.

**What it does:** adds one table (`SiteVersion`: a site id and a random id), four small functions and 12 triggers: insert, update and delete on `Blob`, `Tag` and `Link`; insert and update on `Site`; update on `User`, acting only when the username changed. Each runs once per statement. It changes no existing table, column or row.

**Does old code keep working?** Yes. Nothing in the app or worker knows about the table. The one new risk is that the triggers run inside existing writes, so a broken trigger would fail publishes and settings saves. The tests cover this, and the undo removes it.

**Locks:** adding triggers blocks writes to those five tables, but not reads, for the moment the migration runs. It takes all five locks first and gives up if any one takes over 3 seconds to get, rolling everything back. The deploy then fails with nothing changed, and Prisma needs `prisma migrate resolve --rolled-back 20261227120000_site_version` before the next deploy.

**Undo:** `undo.sql` beside the migration. It drops the triggers first and the table last, in one transaction, so writes never meet a trigger without its table. Prisma still lists the migration as applied afterwards, so bringing it back takes a new migration. It briefly blocks reads as well as writes, and also gives up after 3 seconds; run it again if so. Safe at any time, including after PR 3, because a failed lookup falls back to 60 seconds. **Lost: only the ids**, which mean nothing outside the cache.

**Preview database:** all Vercel previews share one, separate from production, and a pushed migration runs there at once. So the SQL is tested and reviewed before the branch is pushed, and never edited afterwards.

### 3. App: use the version, no database change

- `lib/site-cache.ts`: `siteCache({ siteId, name, deps, tags }, fn)`, a thin wrapper over `unstable_cache`, and the switch `VERSIONED_SITE_CACHE`. The version lookup uses React's `cache`, so a page makes one.
- Replace `unstable_cache` in `site.ts` (19 places), `lib/listing/{query,authors}.ts`, `lib/post/{footer,hosts}.ts` and `lib/annotations/server.ts`.
- **Do not store failures.** Four places read `config.json` or a footer file and treat any storage error as "no file". With a 60-second expiry that passes quickly; with an hour it would not. A missing or invalid file is still cached. Any other storage error leaves the cache empty and falls back for that one view.
- **No version** (lookup failed, or the table is gone): the current minute goes in the key, because Next serves an expired entry once more, however old it is.
- Undo: set the switch to `false`, or roll the deploy back.

Later, once the open `site.ts` PRs are in: load the access check once per page view instead of 6 to 8 times.

## Fitting around open PRs

- **Order: PR 1 live, then PR 2, then PR 3.** PR 1 also carries the one-statement tag update, without which PR 2 would slow down parallel publishes. Without its retries, a file change lost in the worker would stay hidden for an hour after PR 3.

- PRs 1 and 2 share no files with #1640, #1641 or #1643. PR 2 and pull request previews (#1644) both edit `schema.prisma` and add a migration; both only add, so either order works.
- PR 3 edits `site.ts`, which all four change, but one line per cached read. Build it on a branch now; open it after PR 2 is merged.
- Previews (#1644): each preview should be checked for whether it is its own `Site` row. If so it gets its own version with no extra work.

## Costs to accept

- During a long publish the id changes with each file, so a page viewed meanwhile re-reads its data each time, where today it does so at most once a minute. Measure this after PR 3; if it matters, use the 60-second key while a publish is running.
- Each file, tag and link write updates the site's version row too. A write therefore holds a lock on that row until its transaction ends, and other writes to the same site wait. For single statements that hardly shows. The worker's tag update was a transaction over several round trips, so it had to become one statement first. Files per second in a local test, 10 writers on one site, simulated 5 ms round trips: today 285; triggers with the old tag code 49; triggers with one statement 753.
- Several bulk settings updates at once, each covering many sites, can deadlock. They do so without the triggers too (38 of 600, against 40 of 600 with them).
- `TRUNCATE` fires no trigger, and moving a file to another site renews only the new site. No code does either.

## Tests

- **Triggers, on real Postgres:** each write path changes the id (insert, update, delete, `createMany`, upsert, raw SQL); other sites' ids do not change; a rolled-back write changes nothing; deleting a site and an account works; username change covers all the user's sites; two writers on two sites in opposite order do not deadlock.
- **Guard:** a test lists the tables the cached reads use and fails if one has no trigger.
- **Undo script:** run it, then write to every table. Done by hand on a local Postgres 16, like the lock timeouts; CI covers the triggers and races.
- **App:** same id gives a cache hit; new id a miss; no id gives 60 seconds; storage error is not stored; access is checked on a cache hit.
- **After deploy:** publish to a throwaway site with `fl` and read at once, several times. Watch daily database transfer for a week.
