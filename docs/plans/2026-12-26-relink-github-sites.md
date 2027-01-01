# Relink sites that a GitHub refresh unlinked

Bead: `flowershow-p6do`. Status: proposal. **Nothing here has been run on production.**

## What happened

Until #1641, refreshing a GitHub installation in the dashboard, or going through GitHub's install page again, deleted and recreated the stored repository rows. Sites point at those rows, so every site of that user on that installation silently lost its link, and pushes stopped updating it. #1641 keeps the rows.

Checked on a local Postgres 16 with the real route handlers and Prisma. Only GitHub, the login and the sync worker were faked. Two users share one installation, each with a site on the same repository. The check each time: does a push ask the worker for both syncs?

| Then a push | Before #1641 (`e07c112e`) | `main` (`33ea076c`) |
|---|---|---|
| after a dashboard refresh | the refreshing user's site no longer syncs | both sync |
| after the install callback | the refreshing user's site no longer syncs | both sync |
| after webhook "added" (new or known repository) | both sync | both sync |
| after webhook "removed" (another repository) | both sync | both sync |
| after webhook "suspend", then "unsuspend" | both sync | both sync |
| after two refreshes, the callback and "added" at once | a refresh fails with a duplicate-row error | both sync |

**Not covered by #1641, and not this bug:** when access to the repository is really removed and later given back (or the app is uninstalled and reinstalled), the site stays unlinked until someone clicks "Restore connection" in the settings, or runs `fl create --from-github` for it again. That is how it was built.

**Found on the way (`flowershow-u7hp`):** changing the root directory of an unlinked site deleted all its files, and the sync that should replace them was refused. A mistyped folder emptied linked sites too. Fixed in the PR that adds this document.

## Step 1: count (read-only)

Run it only once #1641 is live. It returns counts, no names or ids. The transaction is read-only and stops after 15 seconds.

```sql
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '15s';

WITH lost AS (           -- names a repository, but has no link to it
  SELECT s.id, s.user_id, s.plan, s.gh_repository, s.gh_branch
  FROM "Site" s
  WHERE s.gh_repository IS NOT NULL
    AND s.installation_repository_id IS NULL
    AND NOT s.is_temporary
), link AS (             -- each owner's installations, and their oldest stored repository
  SELECT i.id, i.user_id, i.account_login, i.created_at, i.suspended_at,
         (SELECT min(r.created_at) FROM "GitHubInstallationRepository" r
          WHERE r.installation_id = i.id) AS oldest_repo
  FROM "GitHubInstallation" i
), found AS (            -- the owner's own rows for that repository name
  SELECT l.id AS site_id, count(*) AS n,
         bool_or(k.suspended_at IS NOT NULL) AS suspended,
         bool_or(r.is_private) AS private_repo,
         -- the old refresh recreated every row at once, well after the link was made
         bool_or(k.oldest_repo > k.created_at + interval '1 minute'
                 AND r.created_at < k.oldest_repo + interval '1 minute') AS refreshed,
         -- ...and it synced from GitHub between those two moments
         bool_or(EXISTS (SELECT 1 FROM "Publish" p
           WHERE p.site_id = l.id AND p.source = 'github_webhook'
             AND p.started_at >= k.created_at AND p.started_at < r.created_at)) AS synced_before,
         bool_or((SELECT count(*) FROM "GitHubInstallationRepository" x
           WHERE x.installation_id = k.id
             AND x.created_at < k.oldest_repo + interval '1 minute') = 1) AS only_repo
  FROM lost l
  JOIN link k ON k.user_id = l.user_id
  JOIN "GitHubInstallationRepository" r
    ON r.installation_id = k.id AND r.repository_full_name = l.gh_repository
  GROUP BY l.id
), sorted AS (
  SELECT l.*, coalesce(f.suspended, false) AS suspended,
    coalesce(f.private_repo, false) AS private_repo,
    coalesce(f.only_repo, false) AS only_repo,
    CASE
      WHEN f.n > 1 THEN '3 several matching repositories'
      WHEN f.n = 1 AND f.refreshed AND f.synced_before THEN '1 unlinked by a refresh (likely)'
      WHEN f.n = 1 AND f.refreshed THEN '2a refreshed, no earlier sync on record'
      WHEN f.n = 1 THEN '2b repository there, other cause'
      WHEN EXISTS (SELECT 1 FROM link k WHERE k.user_id = l.user_id
        AND lower(k.account_login) = lower(split_part(l.gh_repository, '/', 1)))
        THEN '4 app installed, repository not in our list'
      ELSE '5 no installation for that account'
    END AS grp,
    -- the last publish did not come from GitHub: the next sync would overwrite it
    coalesce((SELECT p.source <> 'github_webhook' FROM "Publish" p
      WHERE p.site_id = l.id ORDER BY p.started_at DESC LIMIT 1), false) AS published_directly
  FROM lost l LEFT JOIN found f ON f.site_id = l.id
)
SELECT coalesce(grp, 'all') AS "group",
  count(*) AS sites,
  count(DISTINCT user_id) AS owners,
  count(*) FILTER (WHERE plan = 'PREMIUM') AS premium,
  -- what step 2 would link
  count(*) FILTER (WHERE grp LIKE '1 %' AND NOT published_directly AND NOT private_repo
    AND NOT suspended AND gh_branch IS NOT NULL) AS relinkable,
  -- the same, where no other repository was recreated with it: could also be a swap and back
  count(*) FILTER (WHERE grp LIKE '1 %' AND NOT published_directly AND NOT private_repo
    AND NOT suspended AND gh_branch IS NOT NULL AND only_repo) AS relinkable_alone,
  count(*) FILTER (WHERE published_directly) AS published_directly,
  count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM "Blob" b WHERE b.site_id = sorted.id)) AS empty,
  count(*) FILTER (WHERE private_repo) AS private_repo,
  count(*) FILTER (WHERE suspended) AS suspended,
  count(*) FILTER (WHERE gh_branch IS NULL) AS no_branch
FROM sorted GROUP BY ROLLUP (grp) ORDER BY grp NULLS LAST;

ROLLBACK;
```

| Group | Meaning | Proposal |
|---|---|---|
| 1 | One matching repository, recreated together with all the others well after the link was made, and the site synced from GitHub between those two moments. That is the trace the old refresh leaves. | Restore |
| 2a | The same trace, but no GitHub publish on record from before it. Publish history starts in May 2026, so earlier victims land here. | Owner decides |
| 2b | One matching repository, no trace: access was removed and given back, or the app was reinstalled | Owner decides |
| 3 | The name matches in several installations | Owner decides |
| 4, 5 | No stored repository with that name. Mostly access that is really gone, but also repositories or accounts renamed since. | Nothing to link to |

`relinkable` is exactly what step 2 would link: group 1 without the exclusions below.

`empty` counts sites with no pages at all, for example after the root directory bug above. Those owners should click "Restore connection", since linking alone leaves the site blank until the next push.

**The trace is strong evidence, not proof.** It looks the same if the owner took the installation's only repository out and later put it back; `relinkable_alone` shows how many could be that. The same goes for a repository removed, restored and then refreshed.

## Step 2: restore the links

**Recommended: if `relinkable` is a handful, ask those owners to click "Restore connection".** They choose the moment, and it syncs at once, so they see the result. Owners who have since published directly need a warning first: that sync overwrites what they published.

**Otherwise, link a reviewed list with the SQL below.** It starts no sync, so each site updates at its next push.

- **Left out:** private repositories, sites last published directly, suspended installations, and sites without a branch. Private ones are left out because the settings page has been telling these owners that syncing is off, so they may have added notes they don't want published.
- **Risks:** the next push mirrors the whole repository, so it brings back pages the owner deleted directly on the site (those deletions aren't recorded). The "access lost" box disappears, so until that push the site looks connected but is out of date. A repository renamed and replaced by another of the same name would be linked wrongly; for a short list, check on GitHub that the last synced commit is in the repository.
- **Undo:** save the returned rows. Set `installation_repository_id` back to null for each `site_id` that still has that `repo_row`. This can't take back content that a push has published meanwhile.
- **Don't use `scripts/backfill-repo-ids.ts` for this:** it also links groups 2 and 3, picking any match.

Order: run it as it is (it rolls back), compare the rows with `relinkable`, review the ids, then add them and run it with `COMMIT` in one batch. Don't hold the transaction open to look at the rows: publishing to those sites waits meanwhile.

```sql
BEGIN;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '3s';

UPDATE "Site" s SET installation_repository_id = m.repo_row -- once #1644 is live, also: , pr_previews = false
FROM (
  SELECT l.id AS site_id, l.gh_repository AS name, min(r.id) AS repo_row
  FROM "Site" l
  JOIN "GitHubInstallation" i ON i.user_id = l.user_id
  JOIN "GitHubInstallationRepository" r
    ON r.installation_id = i.id AND r.repository_full_name = l.gh_repository
  CROSS JOIN LATERAL (SELECT min(created_at) AS oldest
    FROM "GitHubInstallationRepository" WHERE installation_id = i.id) o
  WHERE l.installation_repository_id IS NULL AND l.gh_branch IS NOT NULL AND NOT l.is_temporary
  GROUP BY l.id, l.gh_repository
  HAVING count(*) = 1                       -- one match, so nothing to choose
    AND bool_and(i.suspended_at IS NULL AND NOT r.is_private
      AND o.oldest > i.created_at + interval '1 minute'
      AND r.created_at < o.oldest + interval '1 minute'
      AND EXISTS (SELECT 1 FROM "Publish" p
        WHERE p.site_id = l.id AND p.source = 'github_webhook'
          AND p.started_at >= i.created_at AND p.started_at < r.created_at))
) m
WHERE s.id = m.site_id
  AND s.installation_repository_id IS NULL
  AND s.gh_repository = m.name              -- not disconnected or changed meanwhile
  -- AND s.id IN ('...')                    -- add the reviewed ids before the COMMIT run
  AND (SELECT p.source FROM "Publish" p WHERE p.site_id = s.id
       ORDER BY p.started_at DESC LIMIT 1) = 'github_webhook'
RETURNING s.id AS site_id, s.installation_repository_id AS repo_row;

ROLLBACK; -- for the real run: add the ids above, change this to COMMIT, send it as one batch
```

Both were tried on local data with sites in every group, including a reinstall followed by a refresh, a repository swapped out and back, and a suspended installation. The count matched the seeded cases, the relink changed exactly the `relinkable` ones, a second run changed nothing, and the undo restored the start.

## Decision for Rufus

Run step 1 on production? It only reads. **Recommended: yes.** Step 2 needs a separate yes once the numbers are known.
