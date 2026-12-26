# Pull request previews: spec

**Status**: reviewed twice (Opus, Fable), findings applied; built on branch `feat/branch-previews` as described under "As built" (2026-12-26). Rufus approved the new GitHub App permission on 2026-12-26. Because of the migration, the PR (#1644) needs Rufus's OK before it is merged.
**Tracks**: bead `flowershow-hpbm`, GitHub #1633.

## In short

When someone opens a pull request on a repo that feeds a Flowershow site, Flowershow publishes that pull request to its own address and posts the link on the pull request. New commits update it. Closing the pull request takes it down. Previews never write to the live site.

**How it works:** a preview is a temporary site. It gets its own row in the `Site` table and its own storage folder, and reuses today's sync, rendering and cleanup.

**Three choices to approve:**

| Choice | Recommended | Backup |
|---|---|---|
| GitHub permission | Add one: **Pull requests: read and write**. Each GitHub account owner must approve it before previews work for them. Until then, existing syncs keep working. It also technically allows editing and closing pull requests, which we would not do. | A narrower new permission, **Commit statuses: write**: a link in the checks box, with no comment or list of changed pages. With no new permission at all, no link can appear on the pull request. |
| Who gets it | **Premium sites** first. It is easier to open up later than to take away. | All plans, with a lower cap on Free. |
| Default | **Off**, one switch per site. A private repo's unmerged drafts should not go online without the owner choosing it. | On for public repos, off for private ones. |

## What a user sees

Priya opens pull request #42, "Update parental leave policy", on `acme/handbook`. When the preview is ready, the Flowershow app comments:

> **Flowershow preview is ready**
>
> **[Open the preview](https://handbook-acme-pr-42-k7m2x9qd.flowershow.me)** · built from `3f9c1ab`
>
> Pages changed in this pull request:
> - [`policies/parental-leave.md`](https://handbook-acme-pr-42-k7m2x9qd.flowershow.me/policies/parental-leave)
> - [`policies/README.md`](https://handbook-acme-pr-42-k7m2x9qd.flowershow.me/policies)
>
> Anyone with this link can read the preview. It updates when you push, and goes away when this pull request closes or after 30 days without a push.

The same comment is edited each time, so there is only ever one per site. It lists up to 10 changed pages that exist in the preview, then "and 4 more". Its other states:

- **Some files failed:** "Preview is ready, but 2 files could not be published", with their names.
- **Build failed:** "The preview could not be built", with the reason. If an earlier preview exists, its link stays, with the commit it shows.
- **Over a limit:** "No preview: this site already has 10 open previews. Close a pull request, then push again."
- **Closed:** "Preview removed." Reopening the pull request brings back the same address.

In the site's settings, under the GitHub connection, there is one switch: **Preview pull requests**. Only the site owner can change it, like the rest of the GitHub connection. If the GitHub account has not approved the new permission (we ask GitHub for the installation's current permissions), turning it on shows a link to approve it. Pull requests that are already open get a preview at their next push.

## How sync works today

1. GitHub sends a `push` to `app/api/webhooks/github-app/route.ts`. The handler finds sites whose `ghBranch` and repository match, and calls the worker's `/sync` for each.
2. `/sync` (`apps/cloudflare-worker/src/worker.js`) cancels any unfinished publish for that `siteId` and starts `GitHubSyncWorkflow`.
3. The workflow lists the repo's files at `ghBranch`, compares them with the site's `Blob` rows by sha, and writes changed files to `{siteId}/main/raw/{path}` in R2. The `main` in that key is a fixed word, not the git branch.
4. R2 events reach the queue consumer, which writes `Blob`, `Link` and `Tag` rows and the search index. It ignores keys outside `main`. `PublishFinalizerWorkflow` closes the publish.
5. The middleware turns `{subdomain}.flowershow.me` into a site through a lookup, checks access, then rewrites to the page or file route.

Everything is keyed by `siteId`: `Blob` is unique on `(siteId, path)`, and so are storage, search, links and caches. One site cannot hold two versions of a page.

## Approaches

**A. A preview is a temporary site (recommended).** It has its own `siteId`, so the storage, queue, link and page code work as they are, and a preview build has no key in common with the live site. Temporary sites already stop resolving once expired, are deleted nightly with their storage and search index (`cleanupExpiredSites`), and are left out of billing (`isTemporary: false` filters). Cost: a full copy of the site per pull request, and site lists must leave previews out.

**B. Add a branch to `Blob`, storage keys and every query.** Stores only the differences, but changes the key used by every read path, including access checks. One missed filter would show drafts on a live site. Rejected.

**C. A GitHub Action in the user's repo that runs `fl` and comments.** Needs nothing from us, but each user adds a workflow file and a token secret. It is not "like Vercel". Rejected as the product.

## Design

### Data

Four columns on preview rows, one on real sites. All are additive:

| Column | Meaning |
|---|---|
| `previewOfId` | The live site. `onDelete: SetNull`, so the nightly job can still find and clean up the preview. |
| `previewPrNumber` | Set only on previews. Site lists filter on it being null. Unique together with `previewOfId`. |
| `previewHeadSha` | The commit the preview should show. |
| `previewPublishId` | The current build, set by the app before it starts one, so it can always be found and stopped. |
| `prPreviews` (real sites) | The switch. Default false. |

A preview row also has `isTemporary = true`, `expiresAt` = last push + 30 days, no `anonymousOwnerId`, and the live site's owner. Rendering settings and plan are copied from the live site on every build, so it looks the same. `customDomain`, `ghRepository`, `ghBranch` and the installation link stay empty, so a push can never match a preview.

### Address

`{live subdomain}-pr-{number}-{8 characters}.flowershow.me`, with the live part shortened to fit DNS's 63-character limit. It is a single label, so the wildcard domain already covers it. The last part is there because a private repo's drafts would otherwise be guessable. It is derived from the existing `SITE_ACCESS_JWT_SECRET`, the live site's id and the pull request number, so reopening gives the same address even after cleanup. `projectName` is set to the same string, because the public lookup by username and site name would otherwise reveal the address.

### GitHub permission and events

The live app holds contents, metadata and administration (read) and repository webhooks (write), and receives `push` and `repository` (checked through GitHub's public API, 2026-12-26). None of these lets it receive pull request events or write on a pull request. **A link on the pull request therefore needs a new permission.**

- **Add:** Pull requests, read and write. This one permission covers the `pull_request` event, the list of changed files, and creating and editing the comment.
- **Effect on current users:** GitHub emails every account that installed the app, including Free users who cannot use previews. In an organisation, only an owner can approve, so a site owner may have to ask them. Approval covers all the repos the app is installed on. Until they approve, the app keeps its current permissions, so **live sync carries on**. Only previews wait for approval.
- **Suggested later, as a separate change:** drop administration (read) and repository webhooks (write). I found no use of either in this repo; Ola should confirm. Removals take effect at once, so they should not be mixed into this rollout.
- **Who does it:** Ola owns the app's settings. Doing it early is safe, because the webhook handler ignores events it does not know.

Narrower option: "Commit statuses: write" puts a link in the checks box, using the `push` events we already get. Pushes to forks never reach us, and deleting a branch would remove its preview. We would build every pushed branch, with or without a pull request, and branches left after a merge would stay up until they expire. Owners must approve this one too, so the choice is about how much access we ask for, not whether we ask.

### Flow

| Event (`pull_request`) | What happens |
|---|---|
| `opened`, `reopened`, `synchronize` | For each site on that repo with the switch on, Premium, public, and `ghBranch` equal to the base branch: check the limits, create or refresh the preview row, then call `/sync` with the pull request's current head commit in place of the branch name. |
| `closed` | End the preview (see Cleanup) and edit the comment. |
| Anything else | Ignored. |

- **Skip unrelated pull requests:** build only if the pull request changes a file the sync would publish: inside the site's root directory and not excluded in the live site's config. Dependabot and Renovate are skipped, so they cannot use up the limit. A skipped pull request gets no comment. GitHub returns the changed files in pages, up to 3,000; beyond that, build.
- **Late, repeated or out-of-order events:** the handler never trusts the event's commit or state. It asks GitHub for the pull request, builds its current head only if it is open, and checks once more after creating the row, in case it closed meanwhile.
- **Overlapping builds:** a new build stops the one in `previewPublishId` first. Before every batch, the workflow re-reads the preview row and stops if the preview has ended or the row names another build.
- **Live site guard:** the worker refuses a build whose `siteId` does not match its kind: preview details need a row with `previewPrNumber`, and a live sync needs a row without it. A mistake in the handler then cannot overwrite a live site.
- **The comment** is written by the finalizer as its last step, for previews only, and a failure there never fails the publish. It first checks that this is the preview's newest publish and that the preview has not ended, so an old build cannot replace a newer comment. After writing, it checks again and corrects the comment if the preview ended meanwhile. The repository, installation and pull request number travel with the build, because the preview row does not hold them. It finds the earlier comment by a hidden marker. The sync workflow writes the comment when it fails before the finalizer starts.
- **Excluded files:** if the pull request's `config.json` exists but cannot be used, the build fails rather than ignoring `contentExclude`.
- **Reuse live files:** GitHub allows an installation about 5,000 requests an hour, shared with live sync, and a sync uses one per file. For files whose sha matches the live site, the workflow copies the one in R2 instead of asking GitHub, checks its sha, and falls back to GitHub if a live publish has just replaced it. This only reads the live folder, never writes to it. Without it, a few previews of a large site could delay live publishing.

### Access and search engines

- **Public sites only in v1.** A site with a password or limited to invited people gets no previews, and the switch says why. Its members and sign-in cookies are tied to the live `siteId`, so extending them needs its own review.
- **When a site becomes restricted,** its previews end at once.
- **Anyone with the link can read a preview.** For a private repo this means unmerged drafts, so the switch and the comment both say so. It also means anyone who can push a branch can publish publicly, even where `main` is protected.
- **Never indexed:** the middleware sends `X-Robots-Tag: noindex` on every preview response, and previews are left out of the root sitemap. It also sends `Referrer-Policy: same-origin`, so links out do not reveal the address.
- **Off in previews:** Giscus comments, annotations (they would be deleted with the preview), Flowershow analytics and "Edit this page" links. A site's own analytics script in its custom head still runs.

### Forks and untrusted content

- **Pull requests from forks get no preview in v1** (the head repository's id differs from the base's, or is missing). Anyone can open one, so building them would let a stranger publish pages and scripts under the owner's name and plan. A later version could build one after a maintainer adds a label.
- **Same-repo pull requests need write access to the repo,** so authors are already trusted collaborators. Their scripts run on the preview's own address, as on any Flowershow site.
- **The switch, plan and limits come from the database,** never from `config.json` in the pull request.
- **Everything inserted in the comment is escaped,** including file names inside error messages, and link paths are URL-encoded. A crafted name cannot add links, mentions or markup.

### Limits

Constants in code: 10 open previews per site, and 5,000 files or 1 GB per preview. A site over the size limit gets the "no preview" comment. Previews do not count towards the owner's storage or number of sites.

### Cleanup

There is one action, **end preview**, used when a pull request closes, the switch goes off, GitHub is disconnected, the live site becomes restricted, or the site or account is deleted. It:

1. sets `expiresAt` to now, so the address returns 404 and no batch of a running build continues;
2. writes the `_restricted/{siteId}` marker, so the preview's files on the bucket domain close within about a minute (browsers may keep copies they already fetched for up to an hour);
3. stops the running build, through a worker endpoint with the same secret as `/sync`.

Deleting an account removes its site rows at once, so there the previews' files are deleted directly, because the nightly job could no longer find them.

The nightly job then deletes the row, files and search index. It deletes a row only if it is still expired at that moment, so a preview reopened during the job survives. Reopening removes the marker and builds again. The script that tidies markers must skip ended previews.

GitHub does not resend an event we accepted but failed to process. So the nightly job also asks GitHub whether each open preview's pull request is still open, and ends the preview if not. The 30-day expiry is the last resort, for example when the app was removed. If a Premium plan lapses, no new previews are built and existing ones run out the same way.

## Changes needed

- **App:** migration; `pull_request` handler; end-preview action; switch in settings; a preview flag in the public site lookup, so the middleware can add the headers; expiry checks on the social card, search and robots routes and on public reads by site id, which skip them today; a search collection per preview.
- **Site lists that must leave previews out:** dashboard, account settings, REST, MCP and the root sitemap, plus any other `site.findMany` or `count` found by searching at build time. The sitemap matters most, because it would publish the secret addresses.
- **Worker:** optional preview details on `/sync`; a way to stop a build; reuse of live files; size check; comment step in the finalizer; the live site guard; the expiry recheck and pull request check in the nightly job.
- **Contract, docs, changelog:** the webhook and site lookup entries in `api-contract`, a reference page, and one changelog entry.

## Testing

- **Unit:** every event and skip rule; late, repeated and simultaneous events; an old build never replaces a newer comment; a reopen during the nightly job; a preview sync never writes or deletes under the live `siteId`, and the guard refuses a mismatch; expired previews return 404; previews missing from each list; comment escaping.
- **For real:** a test repo on the dev GitHub App first, then one of our own repos in production. Open, push, close and reopen a pull request, and check that the live site's files and rows are unchanged, that a file's direct bucket address closes, and that a large preview does not hold up live publishing in the shared file queue.

## Rollout

1. Ola updates the app's permission.
2. Merge. The app and the worker both deploy by themselves, in either order, but turn no switch on until both are live (the old worker would build a preview with no size limit and no comment). Until the app's deploy has added the columns, the worker treats every site as a live one, so live sync carries on. The switch is off everywhere, so nothing changes for users. The migration locks `Site` for a moment, for reads too, so merge at a quiet time. Before undoing it, end every preview: the PR says how, and what would be lost.
3. Turn it on for one of our own sites, approve the permission there, and run the real test.
4. Announce it: remove `publish: false` from the changelog entry.

To turn it off, set `pr_previews` to false on every site. No new builds start, and the next nightly job ends every open preview.

## As built

Where the code differs from the design above, and why:

- **The app writes the comment, not the worker.** The worker reports each build to `POST /api/internal/previews`, with the secret the two already share. Everything that needs the new permission is then in one file, `lib/pr-previews/github.ts`, plus one case in the webhook route. Moving to commit statuses means replacing that file and starting builds from `push`.
- **No endpoint to stop a build.** Ending a preview clears `previewPublishId`, and the running build stops at its next batch of 20 files.
- **Ended previews become members-only** as well as expired. Every existing access check then refuses them, so search, social cards and public reads by id needed no new expiry checks, and the marker script keeps their marker. A preview that reaches its 30 days closes at the next nightly job.
- **Headers:** file responses carry `noindex` and the referrer policy as headers; pages carry both as meta tags. The middleware and the site lookup did not change.
- **A lapsed plan** ends previews at the next nightly job, rather than letting them run out.
- **A pull request moved to another base branch** loses its preview at the next push or nightly job.
- **Umami and Google Analytics** set in `config.json` are off in previews too.
- **Turning the switch on needs push access to the repository,** checked with GitHub at that moment, using the owner's own GitHub account. Connecting a repository only takes read access, and previews publish other people's branches. It is not checked again later, but connecting or reconnecting a repository turns the switch off. Turning it off needs no check.
- **A preview refuses most site management:** its dashboard settings, read access, plan and GitHub connection can't be changed.
- **An existing preview is always rebuilt on a push,** even if the pull request no longer changes a published file, so it never shows old content.

## Not in v1

The preview shows the branch itself, not the result of merging it. Left out: previews for restricted sites, forks, branches without a pull request, a list of previews in the dashboard, a banner on preview pages, and visual comparison with the live page.
