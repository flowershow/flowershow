# Cache site data by version

**Goal.** A publish or settings change shows on the next page view, every time, and page views stop re-reading each site's data from Postgres every minute.

**Today.** About 20 cached reads (site config, file tree, page lookup, listings, tags and so on) use Next's `unstable_cache` with `revalidate: 60`. So every active site is re-read each minute, and a page is up to a minute old when the purge call from the publish worker fails. After 60 seconds the first visitor still gets the old copy while a new one is made.

## Design

A new table holds one random id per site. **Database triggers replace the id whenever that site's cached inputs change.** The app reads the id once per page view and adds it to every cache key. New id, new keys, so old copies are never read again.

- **Random id, not a counter.** If the database is ever restored to an earlier point, a counter would repeat numbers already used as cache keys, and old pages would come back. A random id never repeats, and a restored id correctly matches the content restored with it.
- **Triggers, not app code**, because the app, the publish worker and scripts all write these tables.
- **The purge calls stay.** Every cached read keeps its tags, so the existing `revalidateTag` calls keep working as a second signal.
- **One-hour expiry instead of 60 seconds**, as a repair limit, not as the way changes appear. If some input is ever missed, or a bad copy is stored, it heals within the hour.
- **Falls back to today's behaviour** (60 seconds) whenever there is no id: the switch is off, the row or table is missing, or the lookup fails.
- **The access check is never cached.** Each read already loads privacy mode and password version fresh before touching the cache; that stays as it is.

### What the cached reads depend on

I read each one. They use only: `Blob`, `Tag`, `Link`, the `Site` row (settings, domain, project name), the owner's `username`, and files in storage. A stored file always gets its `Blob` row written after it, which changes the id. Not used, so no triggers: members, invites, comments, subscriptions, publishes.

## Three PRs

### 1. Worker: retry failed files (`flowershow-ky9t`), no database change

Today a file whose processing fails is marked done and never retried, so its row stays old. Retry failures that may pass (database or storage unreachable, timeouts); after the last try, mark the file as failed so the publish finishes and purges. Touches `queue-consumer.js`, which no open PR changes.

### 2. Migration only: the table and triggers

Nothing reads the table yet, so it can run in production for a few days before anything depends on it.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "SiteVersion" (
  "site_id" TEXT PRIMARY KEY REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" TEXT NOT NULL
);

-- Shared body: new ids for the sites in the changed rows. The join skips a site
-- being deleted (its files go first); ORDER BY gives every writer one lock order.
CREATE FUNCTION site_version_from_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "SiteVersion" ("site_id", "version")
  SELECT s."id", gen_random_uuid()::text FROM "Site" s
  WHERE s."id" IN (SELECT "site_id" FROM changed)
  ORDER BY s."id"
  ON CONFLICT ("site_id") DO UPDATE SET "version" = EXCLUDED."version";
  RETURN NULL;
END $$;

-- Blob, Tag and Link: one trigger each for insert, update and delete, once per
-- statement, with the changed rows as `changed`.
-- Site: after insert or update, per row. User: after update of username, per row,
-- for all of that user's sites.

INSERT INTO "SiteVersion" SELECT "id", gen_random_uuid()::text FROM "Site";
COMMIT;
```

**What it does:** adds one table with a row per site, two or three functions and 11 or so triggers. It changes no existing table, column or row.

**Does old code keep working?** Yes. Nothing in the app or worker knows about the table. The one new risk is that the triggers run inside existing writes, so a broken trigger would fail publishes and settings saves. Tests cover this, and the undo below removes it in seconds.

**Locks:** creating a trigger briefly blocks writes to that table. If it can't get the lock in 5 seconds the whole migration rolls back and the deploy fails, rather than holding up publishes. Prisma then needs `prisma migrate resolve --rolled-back <name>` before the next deploy.

**Undo:** `DROP TABLE "SiteVersion"; DROP FUNCTION … CASCADE;` (exact script kept with the PR). Safe at any time, including after PR 3, because a failed lookup falls back to 60 seconds. **Lost: only the ids**, which mean nothing outside the cache.

### 3. App: use the version, no database change

- `lib/site-cache.ts`: `siteCache(siteId, fn, keyParts, { tags })`, a thin wrapper over `unstable_cache`, and the switch `VERSIONED_SITE_CACHE`. The version lookup uses React's `cache`, so a page makes one, before any of the data is read.
- Replace `unstable_cache` in `site.ts` (16 places), `lib/listing/{query,authors}.ts`, `lib/post/{footer,hosts}.ts` and `lib/annotations/server.ts`.
- **Do not store failures.** Four places read `config.json` or a footer file and treat any storage error as "no file". With a 60-second expiry that passes quickly; with an hour it would not. A missing or invalid file is still cached. Any other storage error leaves the cache empty and falls back for that one view.
- Undo: set the switch to `false`, or roll the deploy back.

Later, once the open `site.ts` PRs are in: load the access check once per page view instead of 6 to 8 times.

## Fitting around open PRs

- PRs 1 and 2 share no files with #1640, #1641 or #1643. PR 2 and pull request previews (#1644) both edit `schema.prisma` and add a migration; both only add, so either order works.
- PR 3 edits `site.ts`, which all four change, but one line per cached read. Build it on a branch now; open it after PR 2 is merged.
- Previews (#1644): each preview should be checked for whether it is its own `Site` row. If so it gets its own version with no extra work.

## Costs to accept

- During a long publish the id changes with each file, so a page viewed meanwhile re-reads its data each time, where today it does so at most once a minute.
- Each file, tag and link write updates the site's version row too. A local test with 10 writers and 600 files showed roughly 0–20% more write time.

## Tests

- **Triggers, on real Postgres:** each write path changes the id (insert, update, delete, `createMany`, upsert, raw SQL); other sites' ids do not change; a rolled-back write changes nothing; deleting a site and an account works; username change covers all the user's sites; two writers on two sites in opposite order do not deadlock.
- **Guard:** a test lists the tables the cached reads use and fails if one has no trigger.
- **Undo script:** run it, then publish and read.
- **App:** same id gives a cache hit; new id a miss; no id gives 60 seconds; storage error is not stored; access is checked on a cache hit.
- **After deploy:** publish to a throwaway site with `fl` and read at once, several times. Watch daily database transfer for a week.
