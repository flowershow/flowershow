# Private sites: roles and read access (teams, next step)

Status: v2 after independent critique ([[2026-12-05-private-sites-design-review]], Opus, 2026-12-05), for Rufus's OK. Supersedes [[2026-11-13-teams-roles-and-read-access]] (same goal, now checked against main after the 13 Nov to 5 Dec changes, including the Neon egress work in #1585). Follows the shipped phase 1 ([[2026-11-07-teams-phase1-site-collaborators-design]]: owner + editor, PRs #1532 to #1536, `fl` 2.11.0). Code facts: [[2026-12-05-private-sites-read-paths]]. Beads: `flowershow-dbg.19` (close today's leaks) then `flowershow-dbg.18` (admin role) then `flowershow-dbg.17` (who can read, viewer and commenter). GitHub #1374 is covered by this and gets a reply after it ships.

## Goal

Google Docs-style sharing for a site: the owner (or an admin) decides who can read it, and each invited person has one role. An uninvited or anonymous reader cannot reach a private site's content by any route.

## Done-check

1. An owner or admin sets **Who can read** to *Only invited people*. A viewer invited by email signs in (magic link is enough) and reads the site. A signed-in user who was not invited, and an anonymous visitor, get a sign-in or "no access" page instead of content on **every** read route: pages and RSC payloads, `.md` and other raw files, images and derived images, the bucket domain, `sitemap.xml`, `rss.xml`, `llms.txt`, `robots.txt`, search, social cards, the public tRPC reads, annotations, the REST API, MCP tools and `fl`. Playwright proves pages, raw files, images and sign-in for an anonymous visitor and an uninvited signed-in user on a subdomain site and a custom-domain site; route integration tests cover every `/api/*` row of the recon.
2. Commenters can leave and reply to annotations on a private site; viewers cannot. Public sites are unchanged.
3. An owner can make a member viewer, commenter, editor or admin. Editors publish and see publish history and annotations but not settings or members. Admins see settings, builds and members and can invite, remove and change roles below admin. Existing editors are migrated to admin so nobody loses access. Released `fl` 2.11 keeps working and never treats a shared site as the caller's own.
4. A signed-in member of any role reads a password-protected site without the password (closes `flowershow-dbg.12`).
5. Restricted reading needs Premium, gated through `getEntitlements`. If Premium lapses the site stays closed: only the owner can read it, and the dashboard says why.
6. Docs page, changelog entry with a screenshot, beads closed and synced, draft reply to #1374 for Rufus.

## What the recon changed

The 13 Nov note assumed the password gate was sound and only needed a third mode. Checking main found that **password-protected sites leak today** through two routes that bypass the gate entirely, plus small ones ([[2026-12-05-private-sites-read-paths]], "Pre-existing gaps"):

- **Search.** The browser queries Typesense directly with a public key that can search every collection, and a site's collection is named by its `siteId`, which is public. Anyone can full-text search a password-protected site.
- **The bucket domain.** Every uploaded file is public at `r2.flowershow.app/<siteId>/main/raw/<path>` (ADR 0013), for password sites too. Given a `siteId` and a guessable path such as `index.md`, the file is readable without a password.
- **Images** at raw URLs are open on purpose (ADR 0008, for the image optimizer). The sign-in page has an open redirect in `returnTo` and emits the site description. `robots.txt`, the site's branding, the root sitemap and the status endpoint leak small things.

"Private" cannot mean less than "password-protected" should have meant, so these are closed first, in a PR of their own that helps existing password-site customers now (PR 0). It is also why the plan is not "add `MEMBERS` to the predicate": the predicate is right, the holes are beside it.

## Roles

One ladder; each role includes the ones below it.

| Role | Can | Stored as |
|---|---|---|
| Viewer | Read the site when it is private; read a password-protected site without the password | `SiteMember.role = VIEWER` |
| Commenter | Viewer, plus create and reply to annotations on a private site | `COMMENTER` |
| Editor | Commenter, plus publish (CLI, MCP, REST, dashboard upload, GitHub sync), delete files, see publish history, moderate annotations | `EDITOR` |
| Admin | Editor, plus site settings and site config, Who can read and the password, analytics, invite and remove people below admin, set roles up to admin | `ADMIN` |
| Owner | Admin, plus demote or remove admins, custom domain, root directory, rename, GitHub connection, billing, delete, transfer | `Site.userId` (never a member row) |

Changes from phase 1 and the 13 Nov note:

- **Existing editors become admins.** Today's editor changes settings and sees everything, which is the new admin. A data migration rewrites `EDITOR` rows (members and pending invites) to `ADMIN`; owners can then narrow people to editor. The changelog says so.
- **Password protection and Who can read are admin-level.** Phase 1 gave the password to editors; the new editor is content-only.
- **Admins can invite and set roles** up to admin, and remove or demote anyone below admin. Only the owner demotes or removes an admin, so two admins cannot lock each other out. An invite's role must still be within its inviter's current ceiling when accepted (a demoted or removed admin's pending invites are refused with "ask for a new invite").
- **Lapsed Premium applies to every role.** `siteRole` returns `lapsed` for any member when `getEntitlements(site).isPaid` is false (not `plan === PREMIUM`, so account plans slot in); nobody but the owner can read, comment, publish or manage until it is renewed. Owner actions on members never need Premium.
- **Editors are trusted.** They publish `config.json`, which carries head code, analytics and annotation settings, so "settings are admin-only" holds for dashboard settings, not for what an editor can publish. Said in the docs, as the collaborators page already says for editors today.

### Authorization predicates (`lib/site-authz.ts`)

`siteRole(userId, site)` returns `owner | admin | editor | commenter | viewer | lapsed | null`. Four pure predicates on top, each with a table test:

- `canReadSite`: any role except `lapsed`.
- `canCommentOnSite`: commenter and above.
- `canPublishToSite`: editor and above (replaces `canManageSite` at every publishing call site).
- `canAdminSite`: admin and owner.
- `isSiteOwner`: unchanged.

`canManageSite` is deleted, not aliased. Its roughly 30 references in 17 files are reclassified as publish or admin, and so are the places that compare role strings or query membership directly: `siteAccessDenied` (`lib/site-auth.ts`), the lookup route's `role === 'owner' || role === 'editor'`, MCP `listSites` hardcoding `'editor'`, `user.getSites`, and the three `members: { some: { userId } }` queries (`app/api/sites/route.ts`, `routers/user.ts`, `lib/mcp/deps.ts`) which gain `role: { in: PUBLISH_ROLES }`. A unit test greps that no `'editor'` or `'lapsed_editor'` literal comparison remains outside `lib/site-authz.ts`. `SITE_UPDATE_KEY_ROLE` becomes `owner | admin`. `SiteMember.role` and `SiteInvite.role` default to `VIEWER`, so a path that forgets the role grants the least.

`siteAuthzSelect(userId)` loads `plan`, `planSource` and the caller's member row with its `role`. A new `isRestricted(privacyMode)` helper (`!== 'PUBLIC'`) replaces the `=== 'PASSWORD'` comparisons **except** the four that are about the password itself: the bcrypt check in `login/route.ts`, the `PASSWORD` branch of `setPasswordProtection`, the password form, and the mode branch inside `hasSiteAccess`. A test asserts that the visitor cookie never admits anyone on a `MEMBERS` site.

### Compatibility with released clients

Released `fl` 2.11 defines a shared site as `role == "editor"` and treats every other site in `GET /api/sites` as the caller's own, so a bare name or no name can resolve to it and run a replace-mode sync. After the migration an admin's site must therefore still say `role: "editor"` to those clients. The REST and MCP `role` field keeps its two values, `owner | editor`, where `editor` now means "shared with you and you can publish"; a new `access` field carries the full role (`admin | editor | commenter | viewer`). Viewers and commenters are left out of `GET /api/sites`, MCP `list-sites` and `fl list` (nothing to publish to); a viewer who runs `fl --name owner/name` gets today's "Site not found", as any non-manager does. `fl` shows `access` in `fl list` in a later release; nothing in `fl` blocks this work.

## Read access: "Who can read"

`PrivacyMode` gains `MEMBERS`. Settings shows one control:

- **Anyone** (`PUBLIC`, default)
- **Anyone with the password** (`PASSWORD`, today's)
- **Only invited people** (`MEMBERS`, new)

Setting `MEMBERS` requires a new `Feature.InvitedReaders` in `PREMIUM_FEATURES`, resolved through `getEntitlements` like `PasswordProtection`. Any change to Who can read bumps `tokenVersion` (as setting a password does) so old cookies stop working, clears the password hash when leaving `PASSWORD`, revalidates the site's cache tags, and updates the bucket gate (below). Giscus comments are switched off on `MEMBERS` sites (they post page titles to a public GitHub discussion); the settings page says so.

### How a reader gets in

The site host (`*.flowershow.me`, custom domains) never sees the account session cookie, so a private site cannot check the account at the edge. Phase 1's owner handshake already solves this: the browser goes to the cloud host, which checks the account session and sends it back with a one-time code; the site host then sets a host-only `__Host-` cookie saying "user U on site S". That cookie becomes the **site session** for every role (the cookie keeps its name, so nobody is signed out; the paths gain role-neutral aliases `/_flowershow/site/*` and the old `/_flowershow/owner/*` keep working):

1. A visitor requests any path of a private site. The middleware finds no valid site-session cookie and redirects to `/_login?returnTo=...` on the site host (today's password page). `returnTo` goes through `safeReturnPath` everywhere, including the password form's client-side redirect (today an open redirect).
2. For a `MEMBERS` site the page says "This site is private" with one **Sign in** button, which starts the handshake. `signin` sets a short-lived state cookie that `callback` checks, so a code can only finish in the browser that started it.
3. `authorize` on the cloud host admits anyone with `canReadSite`, not only managers. No account: the login page (GitHub, Google or magic link), then back. If the signed-in user has a pending invite to this site for their verified email, `authorize` accepts it in the same transaction `acceptPending` uses, so "click the invite link, sign in, read" needs no dashboard visit.
4. `callback` sets the site-session cookie and returns to the page. Lifetime stays 7 days.
5. The middleware verifies the cookie at the edge (no database) and gets the role from the per-request site lookup it already makes: it forwards the cookie and the real host to `GET /api/sites/_subdomain|_domain/...`, which verifies the cookie against that host and returns `viewerRole` alongside the routing fields. One uncached fetch per request, as today. A role below viewer or `lapsed` gets the "no access" page: "You're signed in as x@y, but this site hasn't been shared with you. Ask the person who runs it." with **Use a different account** (signs out on the cloud host, clears the site cookie, restarts the handshake). No request-access flow in v1. Both pages send `X-Robots-Tag: noindex` and show the site name only.
6. Owners, admins and editors use the same door, and the same cookie lets any role past the password gate on `PASSWORD` sites (`flowershow-dbg.12`). `/_flowershow/site/me` returns the role (the old `isOwner` stays, meaning "can moderate") so the annotation UI shows moderation to editors and above only.

Removal, role change and lapse apply on the next request because the role is loaded fresh each time; the cookie only identifies the user. Files already fetched, open tabs and presigned URLs issued in the last five minutes survive removal; the docs say so.

### Enforcement: edge first, then every route

Caching is not a design constraint (Rufus, 13 Nov) and is not one in the code: the middleware already makes one uncached site lookup per request, every rendered page and tRPC read checks access **before** its 60-second `unstable_cache` read, and the per-viewer answers are `private, no-store`. #1585 narrowed the site row these paths load; the role lookup is a filtered join on `SiteMember`, not a wider row.

Two layers, as for passwords today:

1. **Edge middleware** (`ensureSiteAccess`): for `MEMBERS` the only way past is a valid site-session cookie whose user `canReadSite`; for `PASSWORD` either that or the visitor cookie.
2. **Every read route checks for itself** (`hasSiteAccess` in `lib/site-access.ts`, already called by all 21 public tRPC reads, `/api/raw`, the annotation routes and the generated-file routes). New signature: verify the site-session cookie (or take the account session on the cloud host), then one query for `{ plan, planSource, members: { where: { userId }, select: { role } } }`, memoised per request in the tRPC context so a page render with a dozen gated reads does one role query. The RSC tRPC context gains the `host` header, which the cookie check needs and which it does not have today. For `MEMBERS` it passes only a user who `canReadSite`; for `PASSWORD` also the visitor cookie. This protects direct calls to the cloud host's `/api/*` and `/api/trpc`, which the middleware never gates.

### Closing the holes (PR 0, for password sites too)

| Surface | Today (password sites) | After PR 0 (password and private sites) |
|---|---|---|
| Search | Browser queries Typesense with a public all-collections key; worker indexes every site | The browser calls `/_search` on the site host (a relative path, so custom domains work). The middleware rewrites it after the gate to a route that also runs `hasSiteAccess` and **builds the Typesense request itself** from an allowlist (`q`, `page`, `per_page`; fixed `query_by`, highlight and collection = this site's id; no filters, presets, unions or `$` references from the client) using a new **search-only** key. The body is never forwarded. The public client key is deleted from Typesense once the proxy is live. Indexing and `enableSearch` semantics are unchanged, so search keeps working on private sites. |
| Bucket domain `r2.flowershow.app` | Every object public | A small Cloudflare Worker on that hostname (`apps/r2-gate-worker`, R2 binding, config in its `wrangler.toml`). **Push model**: the Who-can-read mutation writes the site id to a Workers KV namespace of restricted sites (and removes it on `PUBLIC`); the mutation fails if the write fails; a script reconciles KV against the database. The Worker reads KV (edge-cached, no call to the app), returns 404 for `<siteId>/main/*` keys of restricted sites and for unknown ids, and serves everything else as today. It sets the ADR 0013 sandbox CSP and `nosniff` itself, so sandboxing no longer depends on the dashboard Transform Rules. `<siteId>/assets/*` (dashboard-uploaded logos and favicons) stays public: branding, not content. The bucket's `r2.dev` URL is switched off if it is on (Rufus to check in the Cloudflare dashboard). |
| Images and `/_derived/...` images | Open before the gate; redirect to a presigned URL | Gated like every other raw file. For restricted sites the raw route **streams** the image from R2 with `private, max-age=300` instead of redirecting, so the browser cache works. Pages of restricted sites render images unoptimized through the one image wrapper (plain `<img>` to the site URL, so the browser sends the cookie); public sites keep the optimizer. Amends ADR 0008. Images optimized while a site was public stay in the optimizer cache until its TTL (`minimumCacheTTL`, default 60 s); documented as a window. |
| `/_og` social cards | Served before the gate; site name and description from DB config | Same, but site name only for restricted sites; the sign-in page's metadata likewise. |
| Sign-in page | Ungated `getSiteBranding`; logo via `/api/raw`; `returnTo` unvalidated | `getSiteBranding` gated for restricted sites; the page shows the site name as text and loads nothing from the site; `safeReturnPath` on `returnTo`. |
| `robots.txt` | Served before the gate | `User-agent: * / Disallow: /` for restricted sites. |
| Root `sitemap.xml` | Lists password sites' sitemaps | Lists public sites only. |
| `status` endpoint | Hides file paths from anonymous callers on password sites only | Uses `isRestricted`. |

Everything else (`sitemap.xml`, `rss.xml`, `llms.txt`, `.md` and other raw files, link previews, backlinks and graph data, tag pages, annotations, the REST extended lookup, MCP file reads, `fl`) already sits behind one of the two layers and needs only the `MEMBERS` case in the predicate.

### Password sites

Unchanged for visitors. New: a signed-in member of any role gets in with the site-session cookie and no password; the password page gets a **Sign in** button next to the field. Images are no longer open (above).

## Comments

Annotations are open to any visitor who can read the page (ADR 0015) and moderated by managers. On a **private** site, creating or replying needs `canCommentOnSite` (commenter and above) from the site-session cookie, with the same same-origin check the manager-cookie path already has, and the author name is the account's name, not free text. Viewers see the annotations and a disabled composer: "Ask for commenter access". Public and password sites keep today's rule. Moderation (resolve, delete, bulk) needs editor and above.

## Invites

The invite form gains a role picker (viewer, commenter, editor, admin; default viewer when the site is private, editor otherwise). `SiteInvite.role` already exists; accept copies it to `SiteMember.role`, after checking the role is within the inviter's current ceiling. Inviting an address that is already a member is refused with "change their role in the list". The Members tab shows each member's role with a dropdown for admins and the owner, under the rules above. Limits: 50 members and 20 pending invites per site (readers now count, and a class or team is bigger than an editing group). The invite email names the role ("invited you to view", "to edit"). After accepting, viewers and commenters are sent to the site, not the dashboard.

## Dashboard

- **Site list**: shared sites show a role badge. Viewers and commenters get the card with **Open site** only.
- **Editors**: the site page shows **Publish** (upload), **History** and **Annotations**; no Settings, Members or Analytics.
- **Admins**: everything the owner sees except Billing, Danger zone, Rename, Custom domain, Root directory and GitHub.
- **Settings > Access** becomes Who can read, with the password field under the second option and a note that invited readers and the password need Premium.
- Lapsed Premium on a restricted site: the owner sees a banner, "Premium has lapsed, so only you can read this site until you renew."

## CLI, MCP and REST

See "Compatibility with released clients". No new commands; REST and MCP writes use `canPublishToSite`; the contract gains `access` and keeps `role`. Reading a private site's files from the API or MCP needs editor and above, as today.

## Premium gating

Through `getEntitlements`: `Feature.InvitedReaders` in `PREMIUM_FEATURES`, and `lapsed` from `isPaid`. Inviting any role needs Premium (as today). Account plans are still switched off (`ACCOUNT_PLANS_LIVE` is false on every deployment); when they ship, `isPaid` covers them and nothing here changes.

## Data and migration

- Migration 1 (with PR 1): `SiteMemberRole` gains `VIEWER`, `COMMENTER`, `ADMIN` (three `ALTER TYPE ... ADD VALUE`); defaults become `VIEWER`. Safe with the old code, which never sees the new values until rows use them.
- Migration 2 (its own small PR, deployed **after** PR 1 is live, because a build-time `UPDATE` would hand `ADMIN` rows to the still-running old Prisma client): `UPDATE "SiteMember" SET role = 'ADMIN' WHERE role = 'EDITOR'`, and the same on `SiteInvite`. Tens of rows. **Rufus to confirm before it deploys**: today's editors gain the admin label, nothing is lost.
- Migration 3 (with PR 2): `PrivacyMode` gains `MEMBERS`.
- No other schema change. The role lookup uses the existing `@@unique([siteId, userId])` index.

## PRs

1. **PR 0, close the password-gate holes** (`dbg.19`): search proxy and key removal, bucket-domain Worker with KV, images behind the gate with streaming, `returnTo` fix, robots, root sitemap, branding, status; `isRestricted`; Playwright for each on the password e2e site; Worker tested with miniflare and checked on production with a public and a password site before merge. Ships alone and first.
2. **PR 1, roles** (`dbg.18`): enum values and defaults, predicates, every call site and query reclassified, `access` field in contract and MCP, settings and members UI for admin vs editor, role picker and role changes, inviter ceiling, docs and changelog. **PR 1b**: the editor-to-admin data migration.
3. **PR 2, private sites** (`dbg.17`): `MEMBERS`, Who can read UI and mutation (with KV write and giscus off), site session for every role, state cookie, auto-accept in `authorize`, middleware role via the site lookup, no-access page, `hasSiteAccess` for `MEMBERS` with memoisation and `host` in the RSC context, commenter gate on annotations, lapsed banner, Playwright for anonymous and uninvited-signed-in on both host kinds, route tests for the `/api/*` rows, docs and changelog with screenshot, `dbg.12` closed.

Each PR gets an independent review before merge ([docs/agents/review.md](../agents/review.md)).

## Out of scope (beads)

- Request-access flow and "anyone with the link".
- Per-page or per-folder visibility; private drafts on a public site.
- GitHub-derived access (#1374 levels 2 and 3): the reply will say invited readers cover the need without a GitHub account and ask whether repo-collaborator sync is still wanted.
- Member management over REST and MCP (`dbg.8`), transfer (`.6`), destructive-sync guard (`.7`), Obsidian (`.9`), `fl list` showing `access`.
- Organisations.

## Risks and how this handles them

- **A route the middleware does not front, or an exemption left open.** The recon lists every route; pages, raw files, images and sign-in get Playwright on both host kinds for anonymous and uninvited-signed-in callers, and each `/api/*` row gets a route test. `hasSiteAccess` and `isRestricted` are the single points.
- **The bucket Worker breaks public sites or becomes a dependency on the app.** It never calls the app (KV push), passes public and `assets/` keys through with today's headers plus the ADR 0013 ones, and is checked on production before merge.
- **Search breaks for public sites while the key is rotated.** The proxy ships and is verified on production first; the public key is deleted after.
- **Old `fl` syncs into a shared site.** `role` keeps its two values; `access` is new. Pinned by a test that an admin's site is listed with `role: 'editor'`.
- **Admins locking each other out.** Only the owner demotes or removes an admin.
- **Lapsed Premium silently opens a site.** The gate reads `privacyMode`, not the plan; lapsing never opens anything.
- **Stale caches after a site goes private.** Pages are only reachable through the middleware, which checks on every request; the change bumps `tokenVersion`, revalidates cache tags and writes KV. The optimizer's TTL and the bucket's CDN cache are the only windows, and both need a known id and path.
- **A private site synced from a public GitHub repo is not private**, and pages crawled while public stay in search engines. The docs say so.

## Decisions for Rufus (recommendations in bold)

1. PR 0 closes the search and bucket leaks for existing password sites as the first step. **Yes**: "private" is meaningless otherwise, and password-site customers are exposed now.
2. Bucket domain gate as a Worker in front of `r2.flowershow.app` fed from KV, or move restricted sites' files to a second, non-public bucket? **Worker + KV**: contained, no change to the sync pipeline, in the repo; the Worker never depends on the app being up.
3. Admins can invite and set roles up to admin; only the owner touches admins. **Yes** (Google Docs behaviour).
4. Comments on private sites follow the commenter role. **Yes**: it is the point of the role.
5. Migration of existing editors to admin as its own small deploy after PR 1. **Yes**: the 13 Nov decision, nobody loses access.
6. Member cap 50 (was 20). **Yes**: readers count now.
