# Private sites PR 2: "Only invited people", viewer and commenter — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner or admin sets **Who can read** to *Only invited people*; invited viewers and commenters sign in once and read the site, commenters can leave notes, and nobody else reaches the content by any route; signed-in members of any role read a password-protected site without the password (`flowershow-dbg.12`).

**Architecture:** Two PRs. **PR 2a, site session for every role** (no schema change): the owner handshake cookie `__Host-fs_site_owner` becomes an *identity* cookie ("user U on site S on host H"); every consumer derives the role per request with `siteRole`. A new server-only `lib/site-viewer.ts` turns "account session or site cookie" into `{ userId, role }` with one memoised query, `hasSiteAccess` admits any reader through it (so the second layer covers both restricted modes), the middleware forwards the site cookie to its per-request lookup and gets `viewerRole` back for the edge layer, and the handshake gets a state cookie, `/_flowershow/site/*` aliases and a `role` on `/me`. **PR 2b, Only invited people**: `PrivacyMode.MEMBERS` (migration 3, same deploy as the code), `Feature.InvitedReaders`, `site.setReadAccess` replacing `setPasswordProtection`, the Who can read control, the private sign-in and no-access pages, invites for viewers and commenters (cap 50), readers' cards in the dashboard, the commenter gate on annotations, giscus off, the lapsed banner, Playwright on both host kinds, docs and changelog.

**Tech Stack:** Next.js 15 app router (edge middleware + Node route handlers), tRPC (superjson), Prisma 5.5.2 + Postgres (Neon, pgbouncer transaction mode; migrations over `directUrl`), jose, Zod, `@flowershow/api-contract`, Vitest, Playwright, R2 marker objects via `lib/restricted-site-markers.ts`.

**Spec:** `docs/plans/2026-12-05-private-sites-roles-and-read-access-design.md` ("Read access: Who can read", "How a reader gets in", "Enforcement", "Password sites", "Comments", "Invites", "Dashboard", "Premium gating", "Data and migration" migration 3, "PRs" item 3); review `docs/plans/2026-12-05-private-sites-design-review.md` (A3, A4, A6, A8, A9, A10, A11, B9, D1, D2); recon `docs/plans/2026-12-05-private-sites-read-paths.md`. Beads `flowershow-dbg.17` (this), `flowershow-dbg.12` (closed by PR 2a), `flowershow-d46q` (two of three items folded into Task 8). Code facts below were checked on `private-sites-pr2` at `9e664c1a` (= `origin/main`).

## PR split

| PR | Ships | Why it stands alone |
|---|---|---|
| **2a** `private-sites-pr2a` (Tasks 1 to 4) | `lib/site-viewer.ts`; `hasSiteAccess` admits readers; RSC context gets `host`; handshake aliases, state cookie, identity cookie, callback on the starting host, `/me` with `role`; lookup returns `viewerRole`, middleware honours it; **Sign in** and "Signed in as" on the password page | No schema change. Visible effect: members of any role read a password site without the password (`dbg.12`). Verifiable on a production password site before 2b exists. Security-sensitive handshake change reviewed on its own. |
| **2b** `private-sites-pr2b` (Tasks 5 to 13) | Migration 3, `InvitedReaders`, `setReadAccess` + Who can read, private sign-in and no-access pages, `MEMBERS` enforcement tests, viewer and commenter invites, dashboard, comments gate, lapsed banner, e2e, docs | Everything the user sees as "private sites"; one feature, one changelog entry, one review. |

One PR was rejected because the handshake rewrite and the new mode would be reviewed together (about 40 files); three PRs would leave 2b unable to ship a usable feature on its own.

## Migration 3 in one deploy (decision)

`ALTER TYPE "PrivacyMode" ADD VALUE 'MEMBERS'` and the code that uses it ship in **one deploy** (PR 2b). The Vercel build runs `prisma migrate deploy && prisma generate && next build` (`apps/flowershow/package.json:7`) over `directUrl = POSTGRES_URL_NON_POOLING` (`prisma/schema.prisma:7`), so pgbouncer is not in the path. While the build runs, the old code is still serving: it never reads `MEMBERS` because nothing writes it until the new code is live, and an unused enum value is invisible to a Prisma client. Prisma applies each migration file in one transaction; Postgres 12+ allows `ADD VALUE` inside a transaction as long as the new value is not *used* in the same transaction, and the same file also sets the two `role` defaults to `VIEWER`, which exists since PR 1a (`20261206120000_site_member_roles`), not to `MEMBERS`. Evidence this works on our stack: PR 1a's three `ADD VALUE`s deployed this way with the same Prisma version. The defaults are the only other schema change.

Rehearsal: agents have no production database access, so there is no Neon-branch rehearsal. The rehearsal is CI running `prisma migrate deploy` on its fresh database (the e2e workflow) plus the reasoning above; Task 5 Step 4 runs the same command locally.

Two deploy-safety caveats to settle before merging 2b (Task 13 Step 0): **preview builds.** If PR preview deployments build against the production database, migration 3 runs when 2b's preview first builds, and the preview's Who can read control could write a `MEMBERS` row that production's old client cannot read. Ask Rufus or Ola which database previews use; if it is production, nobody sets **Only invited people** on a real site from the preview. **Skew.** With Vercel Skew Protection, old tabs keep calling the old deployment after the promote; once a `MEMBERS` row exists, those calls fail closed (errors, no leak). Both go in the PR body.

## Rollout

1. **PR 2a** (Tasks 1 to 4): merge on green CI + review; check on production (Task 4). Nothing changes for visitors except a **Sign in** link on password pages.
2. **PR 2b** (Tasks 5 to 13): opened after 2a is live on production; the migration runs in its build. Rufus's go is the merge.

## Rollback

- **Reverting PR 2a** is clean: `authorize`/`callback` go back to `canPublishToSite`, members need the visitor password again, the **Sign in** link disappears, state cookies are ignored. A site cookie issued to a viewer or stranger under 2a is refused by the old `getSiteManagerFromRequest` (role re-checked) and ignored by the old `hasSiteAccess`. No data to undo.
- **Reverting PR 2b: keep the enum value, revert the rest.** The primary rollback is a revert of 2b **except** the migration folder and the `MEMBERS` line in `enum PrivacyMode` in `schema.prisma`. The Prisma client then still reads `MEMBERS` rows, and 2a's code already enforces them correctly: `hasSiteAccess` treats any mode other than `PUBLIC` and `PASSWORD` as members-only (Task 1), `ensureSiteAccess` admits readers by role and the visitor cookie only on `PASSWORD` (Task 3), the login route refuses non-`PASSWORD` sites, and `isRestricted` covers the name-only routes. Invited readers keep reading; owners lose only the Who can read control (the old form shows the site as "protection on"). No data is rewritten. Why a full revert is not an option: the old Prisma client rejects a row whose enum value is not in its generated schema, so the site lookup, every tRPC read of that site and the owner's whole `user.getSites` list would fail.
- **Fallback for a Vercel instant rollback** (which brings back the old build artifact, old client included): `scripts/rollback-members-mode.ts` (Task 5) sets `MEMBERS` sites to `PASSWORD` with `access_password_hash` NULL and `token_version + 1`, leaving the R2 marker in place. Those sites stay closed (the login route answers 400 `Invalid site` without a hash) until each owner sets a password or makes the site public; the script prints the affected site ids and owner emails. Use it only when the primary rollback is not possible.
- `VIEWER`/`COMMENTER` member rows are harmless to old code: under 2a they read restricted sites by cookie (intended), under pre-2a they are inert (PR 1 Review Focus 5). The `VIEWER` column defaults do nothing because every write sets `role` explicitly (PR 1 constraint). Never remove the enum value: Postgres cannot drop one without rebuilding the type.

## Global Constraints

- One ladder: viewer < commenter < editor < admin < owner (`lib/site-authz.ts`). Read: viewer and up. Comment: commenter and up. Publish, history, moderation: editor and up. Settings, Who can read, members: admin and owner. `lapsed` allows nothing; only the owner reads a lapsed restricted site.
- `isRestricted(privacyMode)` (`lib/privacy-mode.ts`) is the only "not public" check. `'PASSWORD'` comparisons appear only in the files and counts listed in `PASSWORD_LITERAL_ALLOWED` (`lib/privacy-mode.test.ts:44-51`); any task that adds or removes one updates the allowlist in the same commit. `'MEMBERS'` is compared only in `lib/privacy-mode.ts` (`isMembersOnly`, Task 5); the same test guards it.
- The site-session cookie keeps its name (`__Host-fs_site_owner`, `fs_site_owner` in dev), lifetime (7 days), key and claims (`sub` user, `aud site-owner:<siteId>`, `host`). It is **identity only**: every consumer derives the role per request with `siteRole` over `siteAuthzSelect(userId)`; no cookie or token ever carries a role. Host-only, HttpOnly, SameSite=Lax, never a `Domain` attribute. The visitor cookie `site_access_<id>` admits only when `privacyMode === 'PASSWORD'`.
- The account session identifies a reader only on an app host (`isAppHost(host)`, `lib/site-host.ts:18-27`: the cloud and root hosts). On a site host, subdomain or custom domain, only the site cookie counts, so identity is always bound to the host it was issued for.
- The handshake stays on the host where it started: `signin` passes its own normalized host, `authorize` sends the callback there when `isSiteOwnHost(host, site)` and to `getSiteOwnOrigin(site)` otherwise; the state cookie, the callback and the site cookie are therefore always on one host.
- Every redirect target taken from `return`, `returnTo` or `callbackUrl` goes through `safeReturnPath` (`lib/safe-return-path.ts`, which already rejects `/_flowershow/owner/` and `/_flowershow/site/`); the handshake's cross-host destination is always `getSiteOwnOrigin(site)` or the cloud origin from env, never from the request.
- `/api/*` and `/api/trpc` are never gated by the middleware (`middleware.ts:35-58`): every read route enforces access itself through `hasSiteAccess` (or `isRestricted` for the "name only" routes). New read paths call `hasSiteAccess`.
- Viewers and commenters never appear in `GET /api/sites`, MCP `list-sites` or `fl list` (PR 1 filters stay); they **do** appear in `user.getSites` (dashboard card with **Open site**). REST `role` stays `owner | editor`, `access` carries the full role. REST and MCP file reads keep needing publish.
- Premium through `getEntitlements`: `Feature.InvitedReaders` for `MEMBERS`, `Feature.PasswordProtection` for `PASSWORD`, checked with `isFeatureEnabled`; `lapsed` from `isPaid`. A site that is not paid can only be set to `PUBLIC`. The gate reads `privacyMode`, never the plan: lapsing never opens anything.
- Any change to Who can read: `tokenVersion: { increment: 1 }`, `accessPasswordHash = null` when leaving `PASSWORD`, `revalidateTag(id)` and `revalidateTag(`${id}-branding`)`, `setSiteRestricted(id, isRestricted(mode))` with PR 0's ordering (marker first when closing a public site, DB first with revert when opening). No KV, no new env var, no dashboard step.
- Limits: `MAX_SITE_MEMBERS = 50`, `MAX_PENDING_INVITES = 20` (`lib/site-invites.ts:6-7`).
- Copy, verbatim: control **Who can read** with options **Anyone**, **Anyone with the password**, **Only invited people**; private sign-in page heading **This site is private**, button **Sign in**; no-access text **You're signed in, but this account doesn't have access to this site. Ask the person who runs it.** (never the account's email on a site host: site owners' HTML runs on that origin and could read it; ruling after the PR 2a review, 2026-12-07) with button **Use a different account**; disabled composer **Ask for commenter access**; owner banner **Premium has lapsed, so only you can read this site until you renew.**
- Private and sign-in pages: `X-Robots-Tag: noindex` (the middleware already sets it on `/_login`), the site name only, nothing fetched from the site's files.
- `lib/site-authz.ts` and `lib/site-owner-session.ts` stay edge-safe; `lib/site-viewer.ts` is `server-only`.
- REST changes are contract-first (`packages/api-contract`), then `pnpm turbo build --filter=@flowershow/api-contract`.
- Markdown is never hard-wrapped. Every commit message ends with `Claude-Session: https://claude.ai/code/session_01KA2bCrwGhhUgN1xSWKca5r`.

## Review Focus

1. **A removed member (or a member of a site whose Premium lapsed) keeps a live site cookie and keeps browsing**: the next request is redirected to `/_login`, which shows the no-access page; raw files and `/api/*` answer 401/404. Pinned by `MEMBERS: viewer, commenter, editor, admin and owner read; lapsed, stranger and anonymous do not` (Task 1) and the e2e `is locked out on the next request after removal` (Task 10).
2. **A cookie minted on one host is presented on another, or a sign-in starts on a custom domain that is not yet live**: the site's subdomain cookie on its custom domain, or site A's cookie on site B (sibling `*.flowershow.me` hosts share no cookies because of `__Host-`, but a forwarded header could carry one); and a `MEMBERS` site whose custom domain was added while private must still be able to go live. Refused by the `aud` and `host` claims (`verifyOwnerToken`), the lookup route only trusts `x-flowershow-site-host` when `isSiteOwnHost(host, site)`, and the handshake completes on the starting host. Pinned by `ignores the cookie when the forwarded host is not one of the site's hosts, or the token is for another site` (Task 3), `authorize sends the callback to the starting host when it is one of the site's hosts` (Task 2) and the custom-domain e2e `a subdomain cookie reads on the subdomain and not on the custom domain` and `a viewer signs in on a custom domain that is not yet live` (Tasks 4, 10).
3. **Direct calls to the cloud host**: `POST /api/trpc/site.getSiteTree`, `GET /api/raw/...`, `GET /api/sites/id/{id}/annotations?path=` on `my.flowershow.app` for a `MEMBERS` site, as an anonymous visitor, as a holder of a visitor password cookie, or signed in to an account that is not a member; and, on a site host, a request carrying only the account session (no site cookie). All UNAUTHORIZED/401/404. Pinned by `every public read throws UNAUTHORIZED on a MEMBERS site for a visitor-cookie holder and an uninvited signed-in user, and passes for a viewer` (Task 7), `MEMBERS: the visitor password cookie never admits` and `on a site host the account session is ignored; only the site cookie counts` (Task 1).
4. **Switching a site from `PASSWORD` to `MEMBERS` while visitors hold password cookies, or back**: old visitor cookies stop working (tokenVersion bump), the hash is cleared, and a later switch back to `PASSWORD` requires a new password. Pinned by `PASSWORD -> MEMBERS keeps the marker, clears the hash and bumps tokenVersion` and `MEMBERS -> PASSWORD needs a password` (Task 6).
5. **Open redirects and flow fixation in the handshake**: `return`, `returnTo`, `state` and `callbackUrl` with `//evil`, `https://evil`, `/\evil`, or `/_flowershow/site/callback?...`; a `callback?code=&state=` URL opened in a browser that did not start the flow. Pinned by `drops an absolute return URL on sign-in` (exists), `callback refuses a missing or mismatched state cookie` and `authorize without state restarts at the site's signin` (Task 2), `never bounces into /_login` (Task 2) and the e2e `login form ignores an external returnTo` (exists).
6. **A viewer on a `MEMBERS` site posts to the annotation status route** (resolve or reopen, with any `authorName`): 403 **Ask for commenter access**; a commenter's resolve records their account name. Pinned by `MEMBERS: a viewer cannot resolve (403); a commenter resolves under their account name` (Task 9).

---

## Enforcement map: which layer decides `MEMBERS` on each read route

Layer 1 is `ensureSiteAccess` (`middleware.ts:505-523`) with `viewerRole` from the lookup (Task 3); layer 2 is `hasSiteAccess` (`lib/site-access.ts:45-78`) via `getSiteViewer` (Task 1). "Name only" means the route already answers with `isRestricted` and serves no content.

| Recon row | Route | `MEMBERS` decided by | Test that pins it |
|---|---|---|---|
| 1 | Host lookup `GET /api/sites/{_subdomain\|_domain\|anon\|user}/{name}` (`app/api/sites/[username]/[projectname]/route.tsx`) | Public routing fields as today; gains `viewerRole` for a forwarded site cookie | `returns viewerRole for a valid site cookie forwarded with the site host` (Task 3) |
| 2 | Rendered pages `/site/...` and their tRPC reads (`server/api/routers/site.ts`, 18 `assertSiteAccess` calls at 1074 to 2726) | Layer 1, then layer 2 in every read (RSC context now carries `host`, Task 1) | `every public read throws UNAUTHORIZED on a MEMBERS site ...` (Task 7); e2e anonymous and uninvited (Task 10) |
| 3 | `/_login` → `app/(public)/site-access/[user]/[project]/page.tsx` | Before the gate by design; shows name only; private/no-access variants | e2e `the sign-in page says the site is private ...` (Task 10) |
| 4 | `POST /api/sites/id/{id}/login` | Refuses: `site.privacyMode !== 'PASSWORD'` → 400 (`login/route.ts:42-49`, unchanged) | `400s on a MEMBERS site: there is no password to check` (Task 7) |
| 6, 6a, 6b, 7 | Raw files, `custom.css`, `/_derived/...` (`app/api/raw/.../route.tsx:120, 298`) | Layer 1 (rewritten after the gate) and layer 2 | `MEMBERS: 401 without a site session; 200 for a viewer` in `raw/route.test.ts` (Task 7); e2e (Task 10) |
| 6c | Bucket domain `r2.flowershow.app` | Marker `_restricted/<siteId>` written by `setReadAccess` via `setSiteRestricted(id, isRestricted(mode))` | `PUBLIC -> MEMBERS writes the marker first ...` (Task 6); production `curl` (Task 13) |
| 8, 17 to 22 | docx, tree, tags, listings, graph, backlinks, changelog, transclusion (tRPC) | Layer 2 (`assertSiteAccess`) | as row 2 |
| 9 | `/llms.txt` (`app/api/llms/.../route.ts:72`) | Layer 1 and layer 2; never generated when `isRestricted` | `MEMBERS: 404 without a site session` in `llms/route.test.ts` (Task 7) |
| 11, 12 | `/rss.xml`, `/sitemap.xml` (`rss/route.ts:76-82`, `sitemap/route.ts:61-67`, both answer 404) | Layer 1 and layer 2 | `MEMBERS: 404 without a site session; 200 for a viewer` in each `route.test.ts` (Task 7) |
| 13 | Root `sitemap.xml` (`app/sitemap.ts:10`, `where: { privacyMode: 'PUBLIC' }`) | Already public-only | e2e `robots.txt disallows everything; root sitemap omits the site` (Task 10) |
| 14 | `/robots.txt` (`app/api/robots/[hostname]/route.ts:40`) | `isRestricted` → `Disallow: /` (name only) | same e2e |
| 15 | `/_og` (`app/api/og/.../route.tsx`) | `isRestricted` → name only | existing PR 0 tests cover `isRestricted`; no change |
| 16 | Search proxy `/_search/multi_search` → `app/api/search/.../route.ts:61` | Layer 1 and layer 2 | `MEMBERS: 401 without a site session` in `search/route.test.ts` (Task 7) |
| 23 | Handshake `/_flowershow/{owner,site}/*` | Before the gate by design; identity only | `owner-routes.test.ts` (Task 2) |
| 24 | Annotations read (`lib/annotations/server.ts:125`, `openPage`) | Layer 2 | `MEMBERS: a stranger with a cookie gets 404` (Task 9) |
| 24a to 24d | Annotation writes: create (`annotations/route.ts:104`), reply and **status** (both through `authorizeAnnotationWrite`, `write-gate.ts:15-57`; status is open to commenters by design, ADR 0015), delete and bulk (publish) | Layer 2 plus the commenter gate on `MEMBERS` (`authorizeVisitorComment`, called from the create route and inside `authorizeAnnotationWrite`, Task 9); delete and bulk need publish as today | `MEMBERS: a viewer cannot resolve (403); a commenter resolves under their account name` and the create and reply tests (Task 9) |
| 25 | `GET /api/sites/id/{id}/status` (`status/route.ts:170`) | `isRestricted` hides paths (name only) | existing test; no change |
| 26 | REST `GET /api/sites`, `GET /api/sites/id/{id}` | Bearer + `siteRole`, metadata only; `privacyMode` enum gains `MEMBERS` in the contract | `tsc` on the `satisfies` (Task 5) |
| 29, 30 | MCP file reads, `fl` | `canPublishToSite` as today | unchanged (PR 1 tests) |
| 32 | Flowershow Umami (`components/public/flowershow-analytics.tsx:15`) | `isRestricted` → off | existing test; no change |

---

## File map

| File | Responsibility |
|---|---|
| `apps/flowershow/lib/site-viewer.ts` (new), `lib/site-viewer.test.ts` | account session or site cookie → `{ userId, role }`, one memoised query |
| `apps/flowershow/lib/site-access.ts`, `lib/site-access.test.ts` | `hasSiteAccess` admits readers; visitor cookie only on `PASSWORD` |
| `apps/flowershow/server/api/trpc.ts`, `trpc/server.ts` | `siteViewerCache` per request; RSC context `host` |
| `apps/flowershow/lib/site-owner-session.ts`, `lib/site-owner-session.test.ts`, `lib/safe-return-path.ts` | `SITE_PATHS` aliases, state cookie name and attributes; `/_login` never a return target |
| `apps/flowershow/middleware.ts`, `middleware.test.ts` | aliases, state cookie at signin, `fetchSite` forwards the site cookie, `ensureSiteAccess` honours `viewerRole` |
| `apps/flowershow/app/api/sites/id/[siteId]/owner/{authorize,callback,me}/route.ts`, `owner-routes.test.ts` | identity cookie for any account, state check, auto-accept invite, `/me` role |
| `apps/flowershow/app/api/sites/[username]/[projectname]/route.tsx`, `route.test.ts` | `viewerRole` |
| `packages/api-contract/src/schemas.ts`, `src/routes/site-owner.ts` | `SiteOwnerStatus.role`, `canComment`; `privacyMode` enum; descriptions |
| `apps/flowershow/app/(public)/site-access/[user]/[project]/{page.tsx,_components/*}` | password form + **Sign in**; private page; no-access page; **Use a different account** |
| `apps/flowershow/prisma/schema.prisma`, `prisma/migrations/20261208120000_privacy_mode_members/`, `scripts/rollback-members-mode.ts` | migration 3 and its rollback |
| `apps/flowershow/lib/entitlements.ts`, `lib/privacy-mode.ts`, `lib/privacy-mode.test.ts` | `Feature.InvitedReaders`, `isMembersOnly`, literal guard |
| `apps/flowershow/server/api/routers/site.ts`, `__tests__/site.test.ts` | `setReadAccess` (replaces `setPasswordProtection`); `MEMBERS` read tests |
| `apps/flowershow/components/dashboard/form/read-access-form.tsx` (replaces `site-password-form.tsx`), `app/(cloud)/dashboard/site/[id]/settings/page.tsx`, `site-tabs-layout.tsx`, `lib/settings-sections.ts` | Who can read control; lapsed banner |
| `apps/flowershow/app/(public)/site/[user]/[project]/{layout.tsx,_components/site-logout-button.tsx,[[...slug]]/page.tsx}` | sign-out for members; giscus off on `MEMBERS` |
| `apps/flowershow/lib/site-authz.ts`, `lib/site-invites.ts`, `server/api/routers/site-member.ts`, `emails/site-invite.tsx`, `app/(cloud)/dashboard/invite/[token]/*`, `components/dashboard/{invite-banner,members-panel,site-card,nav}.tsx`, `server/api/routers/user.ts`, `app/(cloud)/dashboard/site/[id]/members/page.tsx` | viewer and commenter invites, cap 50, readers land on the site, dashboard cards and switcher, reader-only auto-accept, d46q |
| `apps/flowershow/lib/annotations/{http.ts,write-gate.ts}`, `app/api/sites/id/[siteId]/annotations/{route.ts,[annotationId]/replies/route.ts,[annotationId]/status/route.ts}`, `components/public/annotations/page-annotations.tsx` | commenter gate (create, reply, status), account author name, disabled composer |
| `apps/flowershow/e2e/helpers/seed.ts`, `e2e/helpers/trpc.ts`, `playwright.config.ts`, `e2e/specs/{password-protection-custom-domain,members-site,members-site-custom-domain}.spec.ts`, `.github/workflows/e2e.yml`, `e2e/README.md` | e2e |
| `content/flowershow-app/docs/reference/{private-sites.md (new),password-protection.md,collaborators.md,annotations.md}`, `content/flowershow-app/changelog/2026-12-XX-private-sites.md`, `content/flowershow-app/assets/who-can-read.webp`, `CONTEXT.md`, `docs/adr/{0008,0016,0018}-*.md` | docs |

---

## PR 2a: site session for every role

### Task 1: `lib/site-viewer.ts`; `hasSiteAccess` admits readers; RSC context gets `host`

**Files:**
- Create: `apps/flowershow/lib/site-viewer.ts`, `apps/flowershow/lib/site-viewer.test.ts`
- Modify: `apps/flowershow/lib/site-access.ts:1-78`, `apps/flowershow/server/api/trpc.ts:28-36`, `apps/flowershow/trpc/server.ts:23-30`
- Test: `apps/flowershow/lib/site-access.test.ts`

**Interfaces:**
- Consumes: `siteRole`, `roleAllows`, `siteAuthzSelect`, `type SiteRole` (`lib/site-authz.ts`); `readOwnerCookie`, `verifyOwnerToken` (`lib/site-owner-session.ts:89-119`); `isAppHost` (`lib/site-host.ts:18-27`); `prisma` (`@/server/db`).
- Produces:

```ts
// lib/site-viewer.ts  ('server-only')
export type SiteViewer = { userId: string; role: SiteRole | null };
export type SiteViewerCache = Map<string, Promise<SiteViewer | null>>;
/** Who is behind this request on `siteId`: the account session (cloud host) or the site-session cookie verified for this site and `host` (default: the Host header). `role` is derived now, never read from the cookie. */
export function getSiteViewer(siteId: string, headers: Headers, opts?: { session?: { user?: { id: string } } | null; host?: string | null; cache?: SiteViewerCache }): Promise<SiteViewer | null>;

// lib/site-access.ts
type AccessCtx = { session: { user?: { id: string } } | null; headers: Headers; siteViewerCache?: SiteViewerCache };
export async function hasSiteAccess(site: { privacyMode: string; tokenVersion: number; userId: string } | null, siteId: string, ctx: AccessCtx): Promise<boolean>;  // signature unchanged, semantics below
```

- `createTRPCContext` returns `{ session, db, siteViewerCache: new Map(), ...opts }`; `trpc/server.ts` adds `host` to the RSC `Headers` (from `next/headers`, same unwrapping pattern as `cookies()` there).

Semantics of `hasSiteAccess`: PUBLIC or missing site → true. Else `viewer = await getSiteViewer(siteId, ctx.headers, { session: ctx.session, cache: ctx.siteViewerCache })`; `roleAllows(viewer?.role, 'read')` → true. Else if `site.privacyMode === 'PASSWORD'` (the file's one allowed literal) → today's visitor cookie check. Else false. Owner access now comes through `siteRole` (drop the `isSiteOwner` import). Unknown modes behave like members-only, which is closed to visitors.

`getSiteViewer`: `host = opts.host ?? headers.get('host') ?? ''`; user id from `opts.session?.user?.id` **only when `isAppHost(host)`** (the cloud and root hosts; on a site host the account session is ignored, so identity stays bound to the host that issued the cookie), else from `verifyOwnerToken(readOwnerCookie(headers), { siteId, host })`; null without one and **no database call**. Role: `siteRole(userId, await prisma.site.findUnique({ where: { id: siteId }, select: siteAuthzSelect(userId) }))`. Cache key `${siteId}:${userId}`, storing the promise so concurrent reads in one render share one query.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/site-viewer.test.ts  (mock '@/server/db'; real tokens from signOwnerToken; env secret as in site-owner-session.test.ts)
it('on an app host prefers the account session over the cookie', ...)        // host cloud; session user 'u1' + cookie for 'u2' -> userId 'u1'
it('on a site host the account session is ignored; only the site cookie counts', ...)  // host notes-alice.<site domain>; session only -> null, no query
it('verifies the site cookie for this site and host, then loads the role', ...) // VIEWER row, PREMIUM -> { userId, role: 'viewer' }
it('returns null without a cookie, for another site or host, and never queries then', ...)
it('role is null for a non-member, lapsed on an unpaid site, owner for site.userId', ...)
it('memoises per siteId:userId within one cache', ...)                       // two calls, one findUnique

// lib/site-access.test.ts  (mock '@/lib/site-viewer'; keep the jose mock for the visitor cookie)
it('allows PUBLIC and a missing site without looking up a viewer', ...)
it('PASSWORD: the visitor cookie admits; a reader of any role admits without it; lapsed and removed do not', ...)
it('MEMBERS: the visitor password cookie never admits', ...)                 // jwtVerify resolves, viewer null -> false
it('MEMBERS: viewer, commenter, editor, admin and owner read; lapsed, stranger and anonymous do not', ...)
it('an unknown mode is members-only (fails closed for visitors)', ...)
it('passes the request cache through to getSiteViewer', ...)                // same Map instance in opts.cache
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/site-viewer.test.ts lib/site-access.test.ts`
Expected: FAIL (module missing; `MEMBERS` viewer returns false).

- [ ] **Step 3: Implement** `lib/site-viewer.ts`, the `hasSiteAccess` branches, `siteViewerCache` in `createTRPCContext`, `host` in the RSC context. Comment at the top of `site-access.ts`: "Two restricted modes, one rule: a reader gets in; only PASSWORD also admits the visitor cookie."

- [ ] **Step 4: Run tests, the literal guard and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib && pnpm exec tsc --noEmit`
Expected: PASS; `lib/privacy-mode.test.ts` still reports `lib/site-access.ts: 1`.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(access): site viewer from session or site cookie; hasSiteAccess admits readers of any role"
```

---

### Task 2: Handshake for every role: aliases, state cookie, identity cookie, `/me` with role, Sign in on the password page

**Files:**
- Modify: `apps/flowershow/lib/site-owner-session.ts:21-56`, `apps/flowershow/lib/safe-return-path.ts:14-19`, `apps/flowershow/middleware.ts:445-480` (`siteOwnerRouteIfNeeded`), `apps/flowershow/app/api/sites/id/[siteId]/owner/authorize/route.ts:37-94`, `.../owner/callback/route.ts:45-92`, `.../owner/me/route.ts`, `packages/api-contract/src/schemas.ts:797-801`, `packages/api-contract/src/routes/site-owner.ts`, `apps/flowershow/app/(public)/site-access/[user]/[project]/page.tsx:75-141`, `apps/flowershow/components/public/annotations/page-annotations.tsx:57-59,285-292`
- Create: `apps/flowershow/app/(public)/site-access/[user]/[project]/_components/{site-signin-button.tsx,signed-in-as.tsx,switch-account-button.tsx}`
- Test: `lib/site-owner-session.test.ts`, `lib/safe-return-path.test.ts`, `middleware.test.ts`, `app/api/sites/id/[siteId]/owner/owner-routes.test.ts`

**Interfaces:**
- Consumes: Task 1 `getSiteViewer`; `safeReturnPath`; `createOwnerCode`/`consumeOwnerCode` (`lib/site-owner-code.ts`); `isSiteOwnHost`, `getSiteOwnOrigin` (`lib/site-host.ts`); `markCustomDomainLive` (`lib/custom-domain-redirect.ts:29`); `resolveAuthRedirect` behaviour (`lib/auth-redirect.ts`, first-party hosts only).
- Produces (`lib/site-owner-session.ts`):

```ts
export const SITE_PATHS = { signin: '/_flowershow/site/signin', callback: '/_flowershow/site/callback', me: '/_flowershow/site/me', signout: '/_flowershow/site/signout' } as const;  // OWNER_PATHS stay and route identically
export const STATE_COOKIE_MAX_AGE = 600;                     // 10 minutes
export function stateCookieName(): string;                   // '__Host-fs_site_state' when secure, else 'fs_site_state'
export function stateCookieAttributes(maxAge?: number): { httpOnly: true; secure: boolean; sameSite: 'lax'; path: '/'; maxAge: number };
export const STATE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
```

- Contract: `SiteOwnerStatusSchema = z.object({ isOwner: z.boolean(), role: SiteAccessSchema.nullable(), canComment: z.boolean() })` (`isOwner` keeps meaning "can moderate"; `role` is null for strangers and `lapsed`).
- `authorize` and `callback` no longer check a role (decision, see Rollback and Review Focus 1): the cookie identifies; every consumer authorizes. `authorize` keeps today's 403 text (`You are signed in, but you cannot manage this site.`) for a missing site and today's 404 for one with no own origin.

Flow with state, on one host: `signin` (middleware) generates `state = base64url(16 random bytes)`, sets the state cookie (`stateCookieAttributes()`), redirects to `${cloud}${api}/authorize?return=…&state=<state>&host=<hostname>` where `hostname` is the normalized host the middleware computed. `authorize` validates `state` with `STATE_PATTERN`, carries `state` and `host` in `selfPath` (so the login round trip keeps them) and sends the callback to **`https://<host>` when `isSiteOwnHost(host, site)`**, else to `getSiteOwnOrigin(site)` (protocol as `cloudOrigin()` decides it). This matters because the gate's `/_login` lives on `getSiteUrl(site)` (the custom domain whenever one is set) while `getSiteOwnOrigin` is the custom domain only once `customDomainLiveAt` is set; without the `host` parameter the state cookie would be set on one host and checked on another. **Without a valid `state` `authorize` redirects to `${origin}${SITE_PATHS.signin}?return=…`** so any entry (bookmark, Task 7's account switch) starts properly. `callback` requires `params.state === cookie`, else `failed()`; on success it sets the site cookie and clears the state cookie (`Max-Age=0`). The one-time code is unchanged.

Going live while private: `customDomainLiveAt` is only written by `markCustomDomainLive` from the public site layout (`app/(public)/site/[user]/[project]/layout.tsx:181`), after the gate. A restricted site whose custom domain nobody can pass the gate on would never go live, so the `/_login` page's `_domain` branch (`user === '_domain'`) also calls `markCustomDomainLive(site)` (same `.catch` logging as the layout): rendering there proves the domain resolves to us.

Password page (`page.tsx` gains `searchParams: Promise<{ returnTo?: string }>`; `returnPath = safeReturnPath(returnTo)`): `viewer = await getSiteViewer(site.id, await headers())`; when `roleAllows(viewer?.role, 'read')` → `redirect(returnPath)` (replaces the `TODO redirect to returnTo` at lines 85 and 100). **Every `redirect()` sits outside any `try`**: the existing `try/catch` at lines 91 to 105 swallows Next's `NEXT_REDIRECT`, so the visitor-cookie check moves into a helper that returns a boolean and the redirect follows it. Under the form: `<SiteSignInButton href={`${SITE_PATHS.signin}?return=${encodeURIComponent(returnPath)}`} />` (an `<a>` reading **Sign in**, with the line "Have an account on this site? Sign in instead of using the password.") when there is no viewer; when a viewer exists but cannot read (non-member or lapsed) render `<SignedInAs email />` instead: "Signed in as {email}; this account isn't a member of this site. Enter the password or" followed by `<SwitchAccountButton siteId returnPath />` (**Use a different account**, defined here and reused by Task 7: `POST ${SITE_PATHS.signout}` then `location.assign(`${cloud}/api/auth/signout?callbackUrl=${encodeURIComponent(`${cloud}/api/sites/id/${siteId}/owner/authorize?return=${encodeURIComponent(returnPath)}`)}`)`; NextAuth's own sign-out confirmation, a cloud-origin `callbackUrl` because `resolveAuthRedirect` allows only first-party hosts, then `authorize` without `state` restarts at the site's signin). The email comes from `prisma.user.findUnique({ where: { id: viewer.userId }, select: { email: true } })`.

`safeReturnPath` also rejects `/_login` (a reader opening `/_login?returnTo=/_login` would otherwise be redirected to itself).

`/me` route: `viewer = await getSiteViewer(siteId, request.headers)`; `role = viewer && viewer.role !== 'lapsed' ? viewer.role : null`; `{ isOwner: roleAllows(role, 'publish'), role, canComment: roleAllows(role, 'comment') }`. `page-annotations.tsx` is a client component and keeps its own string constants (`lib/site-owner-session.ts` imports `jose` and `@/env.mjs`): change `OWNER_ME_PATH` to `'/_flowershow/site/me'` there; only `isOwner` is used until Task 9.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/site-owner-session.test.ts
it('state cookie is host-only, HttpOnly, Lax, 10 minutes, no Domain', ...)
// lib/safe-return-path.test.ts
it('never bounces into /_login', ...)                                             // '/_login?returnTo=/x' -> '/'
// middleware.test.ts (siteOwnerRouteIfNeeded)
it('signin sets a one-time state cookie and sends state and its own host to authorize', ...)  // Set-Cookie fs_site_state=<16+ chars>; Location has &state=<same>&host=notes-alice.test.localhost
it('the /_flowershow/site/* aliases route like the owner paths', ...)
// owner-routes.test.ts
it('authorize carries state and host through login and to the callback', ...)    // callbackUrl and Location both contain state=; Location host is the passed host
it('authorize sends the callback to the starting host when it is one of the site’s hosts', ...)  // host = custom domain with customDomainLiveAt null -> Location on the custom domain; host = evil.example -> getSiteOwnOrigin
it('authorize without a valid state restarts at the site’s own signin', ...)      // 302 to https://notes-alice.test.localhost/_flowershow/site/signin?return=%2Fdocs
it('authorize issues a code to any signed-in account: viewer, lapsed member and stranger alike', ...)
it('authorize still refuses a site that does not exist', ...)
it('callback refuses a missing or mismatched state cookie and sets no site cookie', ...)
it('callback sets the site cookie for any account and clears the state cookie', ...)
it('me reports role and canComment: viewer {false, viewer, false}; commenter canComment; editor isOwner; stranger role null', ...)
it('me reports role null for a lapsed member', ...)
```

Existing tests to update, not delete: `authorize admits an editor and refuses a commenter` → `authorize admits every signed-in account` (the role check moved to the consumers); `callback rejects a code for a user who no longer owns the site` → `callback sets the cookie; me then reports role null`; `callback sets the cookie for an editor and refuses a commenter` → removed in favour of the new names.

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/site-owner-session.test.ts middleware.test.ts "app/api/sites/id/[siteId]/owner"`
Expected: FAIL.

- [ ] **Step 3: Contract first**: `SiteOwnerStatusSchema` fields; `site-owner.ts` descriptions mention the `/_flowershow/site/*` aliases, the `state` query parameter and that the cookie identifies the account while access is decided per request. `pnpm turbo build --filter=@flowershow/api-contract`.

- [ ] **Step 4: Implement** per the interfaces. `siteOwnerRouteIfNeeded` matches both path sets with one `switch` over `[OWNER_PATHS, SITE_PATHS]`. Middleware is edge: `crypto.getRandomValues` and `res.cookies.set` on the `NextResponse.redirect`.

- [ ] **Step 5: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git commit -am "feat(site-session): identity cookie for every role, state cookie, /_flowershow/site aliases, role on /me, Sign in on the password page"
```

---

### Task 3: The edge gate learns the viewer's role

**Files:**
- Modify: `apps/flowershow/app/api/sites/[username]/[projectname]/route.tsx:28-36,169-181`, `apps/flowershow/middleware.ts:483-532` (`fetchSite`, `ensureSiteAccess`; export both for tests)
- Test: `app/api/sites/[username]/[projectname]/route.test.ts`, `middleware.test.ts`, `lib/privacy-mode.test.ts` (allowlist)

**Interfaces:**
- Consumes: Task 1 `getSiteViewer`; `readOwnerCookie`, `ownerCookieName`; `isSiteOwnHost` (`lib/site-host.ts:49-56`); `roleAllows`, `isRestricted`.
- Produces: the public lookup response gains `viewerRole: SiteRole | null` (omitted for bearer-token callers; `Cache-Control: no-store`, `Vary: Cookie`); `fetchSite(req, apiPath)` forwards exactly two headers: `cookie: <ownerCookieName()>=<value>` when the request has that cookie, and `x-flowershow-site-host: <hostname>` (the normalized hostname the middleware computed); `ensureSiteAccess(req, site: InternalSite & { viewerRole?: SiteRole | null }, ph)`.

Lookup rule: `const host = req.headers.get('x-flowershow-site-host'); if (isRestricted(site.privacyMode) && host && readOwnerCookie(req.headers) && isSiteOwnHost(host, site)) viewerRole = (await getSiteViewer(site.id, req.headers, { host }))?.role ?? null;` — one extra query only for cookie holders **on restricted sites**: `viewerRole` is only read by `ensureSiteAccess`, which returns early on public sites, and the per-request lookup path is the one that drove the Neon egress work (`lib/site-access.ts:25-30`). The anonymous shape at lines 171 to 181 adds `viewerRole`.

Gate rule: `if (!isRestricted(site.privacyMode)) return null; if (roleAllows(site.viewerRole, 'read')) return null; if (site.privacyMode === 'PASSWORD') { today's visitor-cookie check } return redirectToSiteLogin(...)`. That adds one `'PASSWORD'` literal to `middleware.ts`: add `'middleware.ts': 1` to `PASSWORD_LITERAL_ALLOWED`.

- [ ] **Step 1: Write the failing tests**

```ts
// route.test.ts
it('returns viewerRole for a valid site cookie forwarded with the site host', ...)      // 'viewer'; findUnique called twice
it('ignores the cookie when the forwarded host is not one of the site’s hosts, or the token is for another site', ...)  // viewerRole null, one query
it('returns viewerRole null to an anonymous caller and no-store headers', ...)
it('public site: no role query even with a cookie', ...)                              // viewerRole null, findUnique called once
// middleware.test.ts
it('fetchSite forwards only the site-session cookie and the real host', ...)          // fetch mock sees cookie 'fs_site_owner=…' (no other cookies) and x-flowershow-site-host
it('ensureSiteAccess lets a reader past a PASSWORD or MEMBERS gate without a visitor cookie', ...)
it('ensureSiteAccess on MEMBERS redirects to /_login?returnTo= for no role, lapsed, and a visitor-cookie holder', ...)
it('ensureSiteAccess on PASSWORD still admits the visitor cookie', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit "app/api/sites/[username]" middleware.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**, then `lib/privacy-mode.test.ts` allowlist.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(middleware): forward the site cookie to the lookup; readers pass the edge gate by role"
```

---

### Task 4: PR 2a e2e, verification, review, PR

**Files:**
- Modify: `apps/flowershow/e2e/helpers/seed.ts` (`resetRolesSiteMembers`, `seed`), `apps/flowershow/e2e/specs/password-protection-custom-domain.spec.ts`, `apps/flowershow/e2e/README.md:80`

**Interfaces:**
- Produces: `ROLES_EDITOR` is also seeded as `EDITOR` of `PASSWORD_CUSTOM_DOMAIN_SITE` (PREMIUM, so not lapsed); `ROLES_ADMIN_2` is a member of `ROLES_SITE` only (the "signed in, not a member" account). `resetRolesSiteMembers` re-upserts that row too. The two custom-domain seeds set `customDomainLiveAt` explicitly: `PREMIUM_SITE` live (`new Date()`), `PASSWORD_CUSTOM_DOMAIN_SITE` **not live** (`null`, as today, and the seed's `update` branch resets it so earlier runs cannot leave it set), so the "domain added while restricted" case is the one the password spec exercises. The spec uses `signInAs` (`e2e/helpers/auth.ts`); the handshake runs for real: custom domain → `cloud.flowershow.local` → back to the custom domain (B1's `host` parameter).

- [ ] **Step 1: Write the spec additions** (project `password-custom-domain`, baseURL the custom domain)

```ts
test.describe('signed-in members', () => {
  test('an editor signs in on a custom domain that is not yet live and reads without the password', async ({ page, context }) => {
    await signInAs(context, ROLES_EDITOR);
    await page.goto('/_flowershow/site/signin?return=%2F');
    expect(new URL(page.url()).host).toBe(PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN);   // the callback came back here, not to the subdomain
    expect(page.url()).not.toContain('/_login');
    expect((await page.request.get('/basic-syntax.md')).status()).toBe(200);
    expect((await getPrisma().site.findUnique({ where: { id: PASSWORD_CUSTOM_DOMAIN_SITE.id } }))?.customDomainLiveAt).not.toBeNull();  // /_login marked it live
  });
  test('a subdomain cookie reads on the subdomain and not on the custom domain', ...)  // handshake at PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL: raw 200 there; then custom-domain '/' -> /_login
  test('is locked out on the next request after removal', ...)       // delete the member row; page.goto('/') -> /_login
  test('a signed-in non-member gets a cookie, no access, and is told so', ...)  // ROLES_ADMIN_2: after the handshake, '/' -> /_login showing "Signed in as <email>" and 'Use a different account', no 'Sign in' link; /api/raw -> 401
  test('the password page offers Sign in with a safe return', ...)   // link 'Sign in' href matches /^\/_flowershow\/site\/signin\?return=%2F/ for returnTo=https://evil
});
```

`password-protection.spec.ts` (subdomain, live not applicable) gains `test('an editor signs in and reads without the password')` with the same shape, so both host kinds are covered in 2a.

- [ ] **Step 2: Run** `cd apps/flowershow && npx playwright test --project=setup && npx playwright test --project=password-custom-domain --project=password-protection --project=custom-domain --no-deps`. Expected: green.
- [ ] **Step 3: Full checks**: `pnpm turbo build --filter=@flowershow/api-contract && pnpm lint && pnpm test` (root). Expected: PASS.
- [ ] **Step 4: Security review** per AGENTS.md: cookie never carries a role; every consumer re-derives it (`grep -rn "readOwnerCookie\|verifyOwnerToken" apps/flowershow --include=*.ts --include=*.tsx` lists only `lib/site-viewer.ts`, `lib/site-owner-session.ts`, `middleware.ts` (forwarding only, no decision), the lookup route and `lib/annotations/http.ts`, each decision followed by `siteRole`/`roleAllows`); `state` compared on the site host only; forwarded host checked with `isSiteOwnHost`; `authorize`'s `host` checked with `isSiteOwnHost`; the session counts only on app hosts; contract `security` for `authorize` stays `sessionCookie`.
- [ ] **Step 5: Open PR** "Site session for every role (private sites PR 2a)"; body: the identity-cookie decision; that `authorize` now redirects any signed-in account to the site's own origin (it maps a public site id to its hostname, which the lookup already exposes); the rollout note that a sign-in started on new middleware and served by an old `authorize` fails once and the retry works, and that two tabs share one state cookie; `dbg.12`; how to verify. **Independent review on opus** (`docs/agents/review.md`): brief = spec, this plan, diff; ask it to break the handshake (fixation, redirects, cross-host cookies). Fix, log the rest as beads.
- [ ] **Step 6: Production check after merge**: on a Premium password site Rufus owns, as an admin in a browser signed in to cloud.flowershow.app: open `<site>/_flowershow/site/signin?return=/` → the page renders without the password; in a private window the password page shows **Sign in**; `curl -s -D - <site>/_flowershow/site/me` prints `Cache-Control: private, no-store` and `{"isOwner":false,"role":null,"canComment":false}`. Close `flowershow-dbg.12`; `bd dolt push`.

---

## PR 2b: Only invited people

### Task 5: Migration 3, `Feature.InvitedReaders`, `isMembersOnly`, contract enum, rollback script

**Files:**
- Modify: `apps/flowershow/prisma/schema.prisma:349,363,455-459`, `apps/flowershow/lib/entitlements.ts:26-53`, `apps/flowershow/lib/privacy-mode.ts`, `apps/flowershow/lib/privacy-mode.test.ts:44-79`, `packages/api-contract/src/schemas.ts:56`
- Create: `apps/flowershow/prisma/migrations/20261208120000_privacy_mode_members/migration.sql`, `apps/flowershow/scripts/rollback-members-mode.ts`
- Test: `lib/entitlements.test.ts`, `lib/privacy-mode.test.ts`

**Interfaces:**
- Produces: Prisma `PrivacyMode = 'PUBLIC' | 'PASSWORD' | 'MEMBERS'`; `SiteMember.role` and `SiteInvite.role` `@default(VIEWER)`; `Feature.InvitedReaders` in `PREMIUM_FEATURES`; `export function isMembersOnly(privacyMode: string | null | undefined): boolean` (`=== 'MEMBERS'`); contract `SiteDetailSchema.privacyMode: z.enum(['PUBLIC', 'PASSWORD', 'MEMBERS'])`.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/entitlements.test.ts
it('InvitedReaders is a Premium feature and not a FREE one', ...)
// lib/privacy-mode.test.ts
it('isMembersOnly is true only for MEMBERS', ...)
it("'MEMBERS' comparisons appear only in lib/privacy-mode.ts", ...)   // same walker, regex as PASSWORD_LITERAL with MEMBERS; allowlist { 'lib/privacy-mode.ts': 1 }
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/entitlements.test.ts lib/privacy-mode.test.ts`
Expected: FAIL.

- [ ] **Step 3: Schema, migration, feature, helper, contract.** Migration:

```sql
-- Private sites PR 2: the third read mode, and the least role as the default.
ALTER TYPE "PrivacyMode" ADD VALUE 'MEMBERS';
ALTER TABLE "SiteMember" ALTER COLUMN "role" SET DEFAULT 'VIEWER';
ALTER TABLE "SiteInvite" ALTER COLUMN "role" SET DEFAULT 'VIEWER';
```

Remove the `// MEMBERS (optional) require NextAuth session` comment in the schema. `scripts/rollback-members-mode.ts` is the **fallback** for a Vercel instant rollback only (header comment says so and points at the Rollback section; the primary rollback keeps the enum value and needs no script): dry-run by default, listing `{ id, projectName, owner email }` of `MEMBERS` sites; `--apply` runs the `UPDATE` from the Rollback section and prints the same list. Contract build.

- [ ] **Step 4: Verify**

Run: `cd apps/flowershow && pnpm prisma migrate dev && pnpm prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code && pnpm vitest run --project=unit lib && pnpm exec tsc --noEmit`
Expected: "Already in sync", diff exit 0, PASS. `tsc` will flag `app/api/sites/id/[siteId]/route.ts:113` only if the contract enum was not widened. The migration's production rehearsal is CI's `prisma migrate deploy` on its fresh database in the e2e workflow (agents have no production database access); run `npx tsx scripts/rollback-members-mode.ts` (dry run) against the local database with one `MEMBERS` site and paste the output into the PR.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(db): PrivacyMode gains MEMBERS, member role defaults to VIEWER; Feature.InvitedReaders; rollback script"
```

---

### Task 6: `site.setReadAccess` and the Who can read control; lapsed banner

**Files:**
- Modify: `apps/flowershow/server/api/routers/site.ts:569-700` (replace `setPasswordProtection`), `apps/flowershow/app/(cloud)/dashboard/site/[id]/settings/page.tsx:9,1300-1303`, `apps/flowershow/app/(cloud)/dashboard/site/[id]/site-tabs-layout.tsx:49-59`, `apps/flowershow/lib/settings-sections.ts`, `apps/flowershow/lib/privacy-mode.test.ts:44-51` (allowlist)
- Create: `apps/flowershow/components/dashboard/form/read-access-form.tsx` (delete `site-password-form.tsx`)
- Test: `server/api/routers/__tests__/site.test.ts` (the `setPasswordProtection` cases at 2300-2420 and 2684-2720 become `setReadAccess` cases), `lib/settings-sections.test.ts` (exists; extend), `app/(cloud)/dashboard/site/[id]/settings/page.test.tsx`

**Interfaces:**
- Consumes: `canAdminSite`, `isFeatureEnabled`, `getEntitlements`, `setSiteRestricted`, `isRestricted`, `isMembersOnly`.
- Produces:

```ts
// server/api/routers/site.ts
setReadAccess: protectedProcedure.input(z.object({ id: z.string().min(1), mode: z.enum(['PUBLIC', 'PASSWORD', 'MEMBERS']), password: z.string().refine(asciiPrintableNoEdgeSpaces...).optional() })).output(fullSiteSchema)
// lib/settings-sections.ts
export function lapsedReadersMessage(site: { privacyMode: string; plan?: Plan | null; planSource?: PlanSource | null }, access: SiteRole): string | null;  // the owner banner text for isMembersOnly && !getEntitlements(site).isPaid && access === 'owner', else null
// components/dashboard/form/read-access-form.tsx
export default function ReadAccessForm({ siteId, features }: { siteId: string; features: { password: boolean; invited: boolean } }): JSX.Element;
```

Rules for `setReadAccess`: caller `canAdminSite` else NOT_FOUND. `PASSWORD` needs `Feature.PasswordProtection`, `MEMBERS` needs `Feature.InvitedReaders` (FORBIDDEN "Only invited people needs a Premium plan"); an unpaid site may only go `PUBLIC`. `PASSWORD` with no stored hash and no `password` → BAD_REQUEST. Writes: `privacyMode: mode`; `accessPasswordHash`: new bcrypt hash when `password` given, kept when staying `PASSWORD`, `null` otherwise; `accessPasswordUpdatedAt: new Date()`; `tokenVersion: { increment: 1 }` when the mode changes or a password is set. Marker ordering as today, generalised: `PUBLIC → restricted`: `setSiteRestricted(id, true)` then DB; `restricted → restricted`: DB only; `→ PUBLIC`: DB then `setSiteRestricted(id, false)` with the existing revert. `revalidateTag(id)`, `revalidateTag(`${id}-branding`)`. The two `=== 'PASSWORD'` comparisons this needs ("hash required", "clear the hash when leaving") go in the allowlist as `'server/api/routers/site.ts': 2`; the deleted form drops `components/dashboard/form/site-password-form.tsx` from it and `'components/dashboard/form/read-access-form.tsx': 2` enters (show the password field; mark it required when the stored mode is not `PASSWORD`). Branch on anything else with `isRestricted`/`isMembersOnly`.

Form: a `<fieldset>` with legend **Who can read**, three radios labelled exactly **Anyone**, **Anyone with the password**, **Only invited people**; the password input (today's validation and help text) only under the second; under the third: "Only people you invite on the Members tab can read. Giscus comments are off on a private site." Options whose feature is off are disabled with "Invited readers and the password need Premium". A site that is already restricted on an unpaid plan may still choose **Anyone** (today's `canRemoveOnly`). Save calls `setReadAccess`. Section anchor `id="readAccess"`.

Banner: `site-tabs-layout.tsx` renders `<p role="status">` with `lapsedReadersMessage(site, access)` above the tabs when non-null.

- [ ] **Step 1: Write the failing tests**

```ts
// __tests__/site.test.ts
it('PUBLIC -> MEMBERS writes the marker first, sets MEMBERS, clears the hash and bumps tokenVersion', ...)
it('PASSWORD -> MEMBERS keeps the marker, clears the hash and bumps tokenVersion', ...)
it('MEMBERS -> PASSWORD needs a password and sets the hash', ...)             // BAD_REQUEST without, hash set with
it('MEMBERS needs Feature.InvitedReaders; an unpaid site may only go PUBLIC', ...)
it('-> PUBLIC updates the DB first and reverts when the marker delete fails', ...)
it('editor cannot set read access (NOT_FOUND)', ...)
// lib/settings-sections.test.ts
it('lapsedReadersMessage: owner of an unpaid MEMBERS site gets the banner; paid, PASSWORD and admins get null', ...)
// settings/page.test.tsx
it('shows Who can read with three options and the password field under the second', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers/__tests__/site.test.ts lib/settings-sections.test.ts "app/(cloud)/dashboard/site"`
Expected: FAIL.

- [ ] **Step 3: Implement** router, form, settings page, banner; update the literal allowlist.

- [ ] **Step 4: Run tests, lint and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit && pnpm lint`
Expected: PASS (`tsc` proves no `setPasswordProtection` reference remains).

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(settings): Who can read with Only invited people; setReadAccess replaces setPasswordProtection; lapsed banner"
```

---

### Task 7: `MEMBERS` enforcement: private sign-in and no-access pages, account switch, sign-out, giscus off, route tests

**Files:**
- Modify: `apps/flowershow/app/(public)/site-access/[user]/[project]/page.tsx`, `apps/flowershow/app/api/sites/id/[siteId]/owner/authorize/route.ts` (the no-state restart from Task 2 is what the switch relies on), `apps/flowershow/app/(public)/site/[user]/[project]/layout.tsx:409-414`, `.../_components/site-logout-button.tsx`, `apps/flowershow/app/(public)/site/[user]/[project]/[[...slug]]/page.tsx:832-836,1230-1240`, `apps/flowershow/lib/privacy-mode.test.ts:49` (layout count 1 → 0)
- Create: `apps/flowershow/app/(public)/site-access/[user]/[project]/_components/{private-site.tsx,no-access.tsx}` (`switch-account-button.tsx` and `signed-in-as.tsx` exist since Task 2)
- Test: `app/api/sites/id/[siteId]/login/route.test.ts` (create), `app/api/raw/.../route.test.ts`, `app/api/search/.../route.test.ts`, `app/api/llms/.../route.test.ts`, `app/api/rss/.../route.test.ts`, `app/api/sitemap/.../route.test.ts`, `server/api/routers/__tests__/site.test.ts`

**Interfaces:**
- Consumes: Task 1 `getSiteViewer`; `SITE_PATHS`; `safeReturnPath`; `isMembersOnly`, `isRestricted`; `env.NEXT_PUBLIC_CLOUD_DOMAIN`.
- Produces: `<PrivateSite siteName signinHref />` (heading **This site is private**, one **Sign in** link); `<NoAccess email lapsed siteId returnPath />` (text from Global Constraints; for `lapsed`: "This site's Premium has lapsed, so only its owner can read it right now."; renders Task 2's `<SwitchAccountButton>`).

Page logic (`site-access/[user]/[project]/page.tsx`): `returnPath = safeReturnPath(searchParams.returnTo)`; `!isRestricted` → `redirect(returnPath)`; `viewer = getSiteViewer(site.id, headers)`; `roleAllows(viewer?.role, 'read')` → `redirect(returnPath)`; `isMembersOnly` without viewer → `<PrivateSite>`; `isMembersOnly` with viewer → `<NoAccess email={user.email} lapsed={viewer.role === 'lapsed'} />` (email via `prisma.user.findUnique({ select: { email } })`); otherwise today's form with Task 2's **Sign in** or "Signed in as" block. Branch with `isMembersOnly`, never with a `'PASSWORD'` literal (the guard in `lib/privacy-mode.test.ts` has no entry for this file). Redirects stay outside any `try` (N3). Metadata stays `title: 'Sign in'`, `noindex`, site name only.

Layout: show the sign-out button when `isRestricted(site.privacyMode)` (removes the layout's `PASSWORD` literal); the button posts to both `/api/sites/id/${siteId}/logout` and `SITE_PATHS.signout`, then `router.refresh()`. Page: `showPageComments && !isMembersOnly(site.privacyMode)` for the giscus block.

Login route: unchanged (`privacyMode !== 'PASSWORD'` → 400); the test pins it.

- [ ] **Step 1: Write the failing tests**

```ts
// login/route.test.ts
it('400s on a MEMBERS site: there is no password to check', ...)
// raw, search, llms, rss, sitemap route tests (mock '@/lib/site-viewer', real hasSiteAccess)
it('MEMBERS: 401 (raw, search) or 404 (llms, rss, sitemap) without a site session; 200 for a viewer', ...)
// __tests__/site.test.ts (same loop as the PASSWORD cases at 1328-1400)
it('every public read throws UNAUTHORIZED on a MEMBERS site for a visitor-cookie holder and an uninvited signed-in user, and passes for a viewer', ...)
it('narrowSiteForCaller withholds sensitive fields from a non-member on a MEMBERS site and returns them to a viewer', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit app/api server/api/routers/__tests__/site.test.ts`
Expected: the login and `narrowSiteForCaller` tests FAIL until implemented; the route and tRPC `MEMBERS` tests PASS already (Task 1 made `hasSiteAccess` admit readers on any mode): they are regression pins. Prove they bite: temporarily make `hasSiteAccess` return `true` for every mode, run again, expect the "without a site session" cases to fail, revert.

- [ ] **Step 3: Implement** pages, components, layout, giscus, allowlist.

- [ ] **Step 4: Run tests, lint and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(private-sites): private sign-in and no-access pages, account switch, sign-out for members, giscus off; MEMBERS route tests"
```

---

### Task 8: Invites for viewers and commenters; readers in the dashboard; cap 50; auto-accept; d46q

**Files:**
- Modify: `apps/flowershow/lib/site-authz.ts:78-82,216-221`, `apps/flowershow/lib/site-invites.ts:6`, `apps/flowershow/server/api/routers/site-member.ts` (`roleInput` default, `inviteSelect`, `acceptInviteRow` exported and returning `siteUrl`, `pendingForMe`, `getInvite`), `apps/flowershow/emails/site-invite.tsx:4-18`, `apps/flowershow/app/(cloud)/dashboard/invite/[token]/{invite-copy.ts,page.tsx}`, `apps/flowershow/components/dashboard/{invite-banner,members-panel,site-card,nav}.tsx` (`nav.tsx:45,105`), `apps/flowershow/server/api/routers/user.ts:70-80`, `apps/flowershow/app/(cloud)/dashboard/site/[id]/members/page.tsx` (copy), `apps/flowershow/app/api/sites/id/[siteId]/owner/authorize/route.ts:63-70`
- Test: `server/api/routers/__tests__/site-member.test.ts`, `__tests__/user.test.ts`, `components/dashboard/{members-panel,site-card}.test.tsx`, `components/dashboard/nav.test.tsx` (create), `app/api/sites/id/[siteId]/owner/owner-routes.test.ts`, `app/api/sites/route.test.ts` (unchanged assertion kept)

**Interfaces:**
- Consumes: `canManageMember`, `inviteWithinCeiling` (unchanged: an admin's ceiling already covers VIEWER and COMMENTER), `getSiteUrl` (`lib/get-site-url.ts`), `normalizeInviteEmail`, `getEntitlements`, `roleAllows`.
- Produces: `INVITABLE_ROLES = ['VIEWER', 'COMMENTER', 'EDITOR', 'ADMIN'] as const`; `MAX_SITE_MEMBERS = 50`; `siteMember.invite` input `role: roleInput.default('VIEWER')`; `export async function acceptInviteRow(ctx, inviteId, userId): Promise<{ siteId: string; access: SiteAccess; siteUrl: string }>` (`inviteSelect.site` gains `subdomain`, `customDomain`); `siteInviteVerb(role: SiteMemberRole)`: VIEWER → `view`, COMMENTER → `comment on`, EDITOR → `edit`, ADMIN → `help run`; `inviteTitle({ inviterName, projectName, role })` names the inviter (`getInvite` and `pendingForMe` return `inviterName` from the `invitedBy` user's name or username); `pendingForMe` filters with `getEntitlements(site).isPaid` and `inviteWithinCeiling(inviterRole, role)` after the query; `MembersPanel` prop `defaultInviteRole: InvitableRole` (members page passes `'VIEWER'` when `isMembersOnly(site.privacyMode)` else `'EDITOR'`); `user.getSites` member branch drops the `PUBLISH_ROLES` filter (`members: { some: { userId: callerId } }`); `dashboardSitePath(siteId, access: PublishAccess)` where `export type PublishAccess = 'owner' | 'admin' | 'editor'`, so `tsc` lists every caller that may now hold a reader; `SiteCard`: for roles without publish the card's link is the site URL with the text **Open site** and no dashboard link; `nav.tsx` (the project switcher also reads `user.getSites`) links reader sites to the site URL (`target="_blank"`) instead of `dashboardSitePath`; invite page and banner redirect to `siteUrl` when `!roleAllows(access, 'publish')`, else `dashboardSitePath` as today. `authorize` (cloud), **only after `state` has validated** and after the session check: `invite = prisma.siteInvite.findFirst({ where: { siteId, email: normalizeInviteEmail(user.email), expiresAt: { gt: now }, role: { in: ['VIEWER', 'COMMENTER'] } } })`; if found, `await acceptInviteRow({ db: prisma }, invite.id, userId).catch(() => undefined)` (the transaction re-checks verified email, plan, inviter ceiling and the cap; a refusal just means no auto-accept). Only reader invites auto-accept: `authorize` is a GET that any page can start by sending a signed-in victim to `<site>/_flowershow/site/signin`, and silently making them an editor or admin would put the site in their `fl list` and MCP `list-sites` where an agent may publish to it. Editor and admin invites keep the explicit **Accept** on the invite page.

Members page copy: "Admins manage settings and members and can invite people. Editors publish and moderate annotations. Commenters read and leave notes; viewers read. Only the owner can change an admin, billing, the domain or delete the site." Limit messages already say "members".

- [ ] **Step 1: Write the failing tests**

```ts
// site-member.test.ts
it('invite defaults to VIEWER and accepts VIEWER and COMMENTER', ...)          // replaces 'invite defaults to EDITOR' and the two PR 1 rejection tests
it('refuses a 51st member and a 21st pending invite', ...)                      // replaces 'refuses a 21st member ...'
it('accept returns the site URL; readers are sent to the site, editors to history, admins to settings', ...)
it('pendingForMe uses isPaid and hides invites whose inviter lost access', ...)
it('getInvite and pendingForMe name the inviter, not the owner', ...)
it('SiteInviteEmail says "view" for a viewer and "comment on" for a commenter', ...)
// owner-routes.test.ts
it('authorize accepts a pending invite for the signed-in verified email before issuing the code', ...)   // member row created, invite deleted, 302 to callback
it('authorize ignores a pending invite for another email or an unverified one', ...)
it('authorize does not auto-accept an EDITOR or ADMIN invite, and none before state validates', ...)
// user.test.ts
it('getSites lists viewer and commenter rows too', ...)                         // where.OR[1] === { members: { some: { userId } } }
// site-card.test.tsx
it('viewer and commenter cards show Open site linking to the site and no dashboard link', ...)
// nav.test.tsx
it('the project switcher links reader sites to the site URL and publisher sites to the dashboard', ...)
// members-panel.test.tsx
it('invite role picker lists Viewer, Commenter, Editor, Admin with the given default', ...)
it('admin sees a dropdown for viewers, commenters and editors; admins and the owner are plain text', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers components/dashboard "app/api/sites/id/[siteId]/owner"`
Expected: FAIL.

- [ ] **Step 3: Implement** per the interfaces. `app/api/sites/route.test.ts` `viewer and commenter rows publish nothing and list nowhere` must still pass (REST keeps the filter).

- [ ] **Step 4: Run tests, lint and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit && pnpm lint`
Expected: PASS; `lib/site-role-literals.test.ts` reports no offenders.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(members): invite viewers and commenters, cap 50, readers land on the site, auto-accept at sign-in, inviter named"
```

---

### Task 9: Comments on private sites

**Files:**
- Modify: `apps/flowershow/lib/annotations/http.ts` (+ `authorizeVisitorComment`), `apps/flowershow/lib/annotations/write-gate.ts:15-57`, `apps/flowershow/app/api/sites/id/[siteId]/annotations/route.ts:104-178`, `.../[annotationId]/replies/route.ts:24-66`, `.../[annotationId]/status/route.ts:23-41`, `apps/flowershow/components/public/annotations/page-annotations.tsx` (props, `/me` handling, composer, Resolve/Reopen), the page that renders it (`app/(public)/site/[user]/[project]/[[...slug]]/page.tsx`, pass `membersOnly`), `packages/api-contract/src/routes/annotations.ts` (descriptions of create, reply and status)
- Test: `lib/annotations/http.test.ts`, `app/api/sites/id/[siteId]/annotations/route.test.ts`, `.../replies/route.test.ts`, `.../status/route.test.ts`, `components/public/annotations/page-annotations.test.tsx`

**Interfaces:**
- Consumes: Task 1 `getSiteViewer`; `isSameOriginRequest`; `isMembersOnly`; `roleAllows`.
- Produces:

```ts
// lib/annotations/http.ts
/** Members-only sites: the signed-in commenter behind a visitor write. Null on PUBLIC and PASSWORD sites (today's rule). */
export async function authorizeVisitorComment(request: NextRequest, site: { id: string; privacyMode: string }): Promise<{ authorName: string } | { response: NextResponse } | null>;
```

Rules: not `isMembersOnly` → null. Otherwise `viewer = getSiteViewer(site.id, request.headers)`; no viewer → 404 `not_found` (same text as a closed page); `!roleAllows(viewer.role, 'comment')` → 403 `forbidden` **Ask for commenter access**; `!isSameOriginRequest(request)` → 403 `forbidden` `Cross-origin request`; else `{ authorName: user.name ?? user.username }`. Create: after `openPage`, `const commenter = await authorizeVisitorComment(request, site)`; store `commenter?.authorName ?? (authorName || null)`. **`authorizeAnnotationWrite` carries the gate for every write on an existing annotation** (replies **and status**, which ADR 0015 opens to anyone who can comment): on the non-manager path, after `openPage` succeeds, it calls `authorizeVisitorComment(request, site)` and returns its `response` on refusal, else adds `authorName?: string` to the result; the replies route stores it as the reply's author and the status route stores it as `resolvedBy` (falling back to the body's `authorName` only when it is undefined, that is on PUBLIC and PASSWORD sites). Without this a viewer could resolve or reopen notes (a write the spec reserves for commenters) under any free-text name. Delete and bulk stay publish-only.

Client: `PageAnnotations` gains `membersOnly: boolean`; `/me` is parsed as `{ isOwner, role, canComment }`. When `membersOnly && !canComment`: the **Comment** button is `disabled` with `title="Ask for commenter access"`, the empty state reads "Only commenters can leave notes here. Ask for commenter access.", reply forms and the Resolve/Reopen controls are hidden. When `membersOnly && canComment`: the name field and "Posting as" line are hidden (the server sets the name).

- [ ] **Step 1: Write the failing tests**

```ts
// http.test.ts
it('authorizeVisitorComment is null on PUBLIC and PASSWORD sites', ...)
it('MEMBERS: a viewer gets 403 "Ask for commenter access"; a commenter gets their account name; cross-origin is 403; no viewer is 404', ...)
// annotations/route.test.ts
it('MEMBERS: a commenter’s note is stored under their account name, whatever authorName says', ...)
it('MEMBERS: a viewer cannot create; a stranger with a cookie gets 404', ...)
// replies/route.test.ts
it('MEMBERS: a commenter replies under their account name; a viewer gets 403; an editor’s reply is byOwner', ...)
// status/route.test.ts
it('MEMBERS: a viewer cannot resolve (403); a commenter resolves under their account name, whatever authorName says', ...)
it('PUBLIC and PASSWORD: status keeps today’s rule (any reader, body authorName)', ...)
// page-annotations.test.tsx
it('members-only site: viewer sees a disabled Comment button, no reply forms and no Resolve/Reopen; commenter composes without a name field', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/annotations "app/api/sites/id/[siteId]/annotations" components/public/annotations`
Expected: FAIL.

- [ ] **Step 3: Implement**; contract descriptions for create, reply and status say "on a members-only site, commenters and above; the author name is the account's".

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(annotations): commenters and above on private sites, author name from the account, viewers see a disabled composer"
```

---

### Task 10: Playwright: members-only sites on both host kinds

**Files:**
- Modify: `apps/flowershow/e2e/helpers/seed.ts`, `apps/flowershow/e2e/helpers/trpc.ts` (+ `trpcQuery`), `apps/flowershow/playwright.config.ts`, `.github/workflows/e2e.yml:53,66`, `apps/flowershow/e2e/README.md`
- Create: `apps/flowershow/e2e/specs/members-site.spec.ts`, `apps/flowershow/e2e/specs/members-site-custom-domain.spec.ts`

**Interfaces:**
- Produces: `MEMBERS_SITE = { id: 'e2e-members-site-id', projectName: 'e2e-members-site' }` (owner `TEST_USER`, PREMIUM, `privacyMode: 'MEMBERS'`, `tokenVersion: 1`, `configJson: { annotations: true }`, test-site fixtures uploaded) with `MEMBERS_SITE_BASE_URL`; `MEMBERS_CUSTOM_DOMAIN_SITE = { id: 'e2e-members-premium-site-id', projectName: 'e2e-members-premium-site', customDomain: process.env.E2E_MEMBERS_CUSTOM_DOMAIN || 'e2e-members.flowershow.local:3000' }` (same settings, seeded **live**: `customDomainLiveAt: new Date()`, so with Task 4's not-live password site both states are covered); users `MEMBERS_VIEWER` (`e2e-members-viewer-id`, `VIEWER`) and `MEMBERS_COMMENTER` (`e2e-members-commenter-id`, `COMMENTER`) as members of both sites; `ROLES_EDITOR` is the signed-in non-member; `resetMembersSiteMembers(): Promise<void>` re-upserts the two rows and restores `privacyMode: 'MEMBERS'`; `trpcQuery(page, path, input): Promise<{ status; code? }>` (GET `${CLOUD}/api/trpc/${path}?batch=1&input=…`). Projects `members-site` (baseURL `MEMBERS_SITE_BASE_URL`, `testMatch: ['**/members-site.spec.ts']`) and `members-custom-domain` (baseURL the custom domain, `testMatch: ['**/members-site-custom-domain.spec.ts']`), both in `chromium`'s `testIgnore` and `teardown.dependencies`; the CI hosts line and the `.env` comment gain `e2e-members.flowershow.local`. `signIn(page, context, user)` helper in the spec: `signInAs` then `page.goto('/_flowershow/site/signin?return=%2F')`.

- [ ] **Step 1: Write the specs** (`serial`; `beforeEach(resetMembersSiteMembers)`)

```ts
// members-site.spec.ts
test.describe('anonymous', () => {
  test('pages, raw files, images and generated files redirect to /_login; the API answers 401/404', ...)  // '/', '/basic-syntax.md', '/assets/image.jpg' -> 307 /_login; /api/raw -> 401; /api/sites/id/<id>/annotations?path=annotations-demo.md -> 404; /llms.txt -> /_login
  test('the sign-in page says the site is private, offers Sign in, is noindex and has no description', ...)
  test('the password endpoint refuses: there is no password to guess', ...)      // POST login form -> 400
  test('robots.txt disallows everything; root sitemap omits the site', ...)
});
test.describe('uninvited, signed in', () => {
  test('the handshake ends on the no-access page naming the account; raw files stay 401', ...)  // getByText(ROLES_EDITOR.email); button 'Use a different account'
  test('direct cloud-host calls are refused', ...)                                  // trpcQuery(page, 'site.getSiteTree', { siteId }) -> UNAUTHORIZED
});
test.describe('viewer', () => {
  test('reads pages, raw files and privately cached images', ...)                  // cache-control 'private, max-age=300'
  test('sees comments but cannot leave one', ...)                                   // Comment button disabled, title 'Ask for commenter access'
  test('is locked out on the next request after removal', ...)                      // delete member row; goto('/') -> /_login no-access
});
test.describe('commenter', () => {
  test('leaves a note under their account name', ...)                               // panel contains MEMBERS_COMMENTER.name, no name field
});
test.describe('owner', () => {
  test('switches Who can read and the gate follows', ...)                           // trpcMutation site.setReadAccess PUBLIC -> anonymous '/' is 200; back to MEMBERS -> /_login
});
// members-site-custom-domain.spec.ts
test('anonymous lands on /_login on the custom host without looping', ...)
test('a viewer signs in and reads on the live custom domain', ...)                 // page.url() host is the custom domain after the handshake; raw 200
test('a subdomain cookie reads on the subdomain and not on the custom domain', ...)  // handshake at the site's subdomain URL: raw 200 there (proves the cookie works), then custom-domain '/' -> /_login
```

- [ ] **Step 2: Seed, projects, hosts, README** (README: the two projects, the hosts entry, the run command).
- [ ] **Step 3: Run** `cd apps/flowershow && npx playwright test --project=setup && npx playwright test --project=members-site --project=members-custom-domain --project=password-protection --project=password-custom-domain --project=site-roles --no-deps`. Expected: green. Then temporarily make `hasSiteAccess` return true for `MEMBERS` and confirm the anonymous tests fail; revert.
- [ ] **Step 4: Commit**

```bash
git commit -am "test(e2e): members-only sites on subdomain and custom domain: anonymous, uninvited, viewer, commenter, owner"
```

---

### Task 11: Docs page, existing docs, ADRs, CONTEXT, changelog

**Files:**
- Create: `content/flowershow-app/docs/reference/private-sites.md`, `content/flowershow-app/changelog/2026-12-XX-private-sites.md` (date = merge day), `content/flowershow-app/assets/who-can-read.webp` (~1440px)
- Modify: `content/flowershow-app/docs/reference/password-protection.md`, `content/flowershow-app/docs/reference/collaborators.md:2-3,32-66,103-114`, `content/flowershow-app/docs/reference/annotations.md:41-48,101`, `CONTEXT.md:35-37`, `docs/adr/0016-site-membership-and-roles.md` (new amendment), `docs/adr/0008-password-protection-scope-and-enforcement.md` (amendment), `docs/adr/0018-bucket-domain-gate-and-restricted-file-serving.md` (one line: the marker is written for every restricted mode)

- [ ] **Step 1: `private-sites.md`** (use the `write-tutorial` skill's rubric; title "Share a site with only the people you invite", description "Set Who can read to Only invited people and invite viewers and commenters by email."): Who can read and its three options; how a reader gets in (invite email → sign in with GitHub, Google or an email link → the site opens; no dashboard needed); what viewers and commenters can do; what is protected (same list as password protection) and the limits (images and files fetched while public stay in caches for up to an hour; file links given out in the last five minutes still work after someone is removed; open tabs keep what they already loaded; pages crawled while public stay in search engines; a site synced from a public GitHub repository is still public there); Giscus comments are off, annotations work for commenters; Premium needed, and what lapsing does ("only you can read it until you renew"); 50 members per site.
- [ ] **Step 2: Existing pages.** `password-protection.md`: the Setup section becomes the **Who can read** control; new paragraph "Members sign in instead": people invited to the site (any role) click **Sign in** on the password page and need no password. `collaborators.md`: description mentions readers; the role table gains **Viewer** and **Commenter** columns (read: yes; leave annotations: commenter only; everything else no); "Choose a role" lists the four roles with one line each; "Leave a site" adds: viewers and commenters have no dashboard page for the site, so they ask the owner or an admin to remove them (no self-serve leave for readers in this release); limits say 50 members. `annotations.md`: "Leaving a comment" adds "On a private site only commenters and above can leave notes, under their account name."
- [ ] **Step 3: CONTEXT.md and ADRs.** CONTEXT: the Site Member entry lists all four roles; a new **Who can read** entry (Anyone / Anyone with the password / Only invited people, `PrivacyMode`). ADR 0016 "Amended 2026-12 (private sites PR 2)": viewer and commenter; the site cookie identifies, roles authorize per request; `MEMBERS`; readers in the dashboard but not in REST/MCP lists. ADR 0008 amendment: third mode; a signed-in member of any role passes the gate without the password; two layers unchanged. ADR 0018: the marker is written for `PASSWORD` and `MEMBERS` alike.
- [ ] **Step 4: Changelog** "Share a site with only the people you invite": intro; bullets: Who can read with three options; invite viewers and commenters; readers sign in with an email link, no password; commenters leave notes under their name; link `[[private-sites|Share a site with only the people you invite]]`. **Fixes**: "People invited to a password-protected site now sign in and read it without the password." Screenshot of the Who can read control from a throwaway Premium site or production after deploy. Check `2026-12-08-password-protection-covers-everything.md` first: if it is still within a few days of merge, add the members line there and keep the new entry for the new capability only.
- [ ] **Step 5: Commit**

```bash
git commit -am "docs: private sites, Who can read, viewer and commenter roles; ADR 0008/0016/0018 amendments; changelog"
```

---

### Task 12: Beads and follow-ups

- [ ] **Step 1:** `bd create "fl settings prints public for a members-only site" --description "apps/cli/cmd/settings.go:61 labels only PASSWORD; MEMBERS shows as public. Fix in the next fl release; also show access in fl list." -p 3 --parent flowershow-dbg`.
- [ ] **Step 2:** `bd comment flowershow-d46q "pendingForMe isPaid+ceiling and inviter naming shipped in PR 2b (Task 8); the accept-vs-demotion race (READ COMMITTED) remains."` and retitle it to the race.
- [ ] **Step 3:** After PR 2b merges (Task 13): `bd close flowershow-dbg.17 --reason "PR 2a #<n>, PR 2b #<m>"`; `bd dolt push`.

---

### Task 13: Full verification, review, PR 2b, production check

- [ ] **Step 0: Preview database check.** Ask Rufus or Ola which database PR preview builds use. If production: the preview's build runs migration 3 early (harmless: additive) and nobody sets **Only invited people** on a real site from the preview until 2b is on production. Record the answer and the skew note (see "Migration 3 in one deploy") in the PR body.
- [ ] **Step 1:** `pnpm turbo build --filter=@flowershow/api-contract && pnpm lint && pnpm test` at the repo root. Expected: PASS.
- [ ] **Step 2:** e2e: `cd apps/flowershow && npx playwright test` (full run with setup and teardown). Expected: green.
- [ ] **Step 3: Security review** per AGENTS.md: `setReadAccess` re-derives the caller's role; `MEMBERS` requires `InvitedReaders`; the visitor cookie never admits on `MEMBERS` (test); no-access page shows only the signed-in account's own email; `authorizeVisitorComment` checks same-origin; the auto-accept reuses `acceptInviteRow`'s checks; no secrets in logs; the rollback script is dry-run by default.
- [ ] **Step 4: Open the PR** "Only invited people: viewer and commenter roles (private sites PR 2b)". Body: the one-deploy migration argument, the preview-database answer and the skew note, the rollback procedure (primary: keep the enum value; fallback: the script), `flowershow-dbg.17`, the e2e projects, the session link line.
- [ ] **Step 5: Independent review on opus** (`docs/agents/review.md`): spec, this plan, diff; ask it to reach content on a `MEMBERS` site by any route in the recon, and to break the account switch. Log the report as a PR comment; fix what matters; beads for the rest.
- [ ] **Step 6:** `gh pr checks <n> --watch`; merge on green CI plus review. The build runs migration 3.
- [ ] **Step 7: Production check** on a Premium site Rufus owns: Settings → Who can read → **Only invited people**; private window: `/` → `/_login` with **This site is private**; `curl -sI https://r2.flowershow.app/<siteId>/main/raw/index.md` → 404; `curl -s https://<site>/robots.txt` → `Disallow: /`; sign in with a second account that is not invited → no-access page with its email; invite it as **Viewer**, click the email link, sign in with the magic link → the site opens; remove it on the Members tab → next load is the no-access page; set a comment as a **Commenter** and see the account name. Paste the results in the PR, then Task 12 Step 3.

---

## Self-review

- **Spec coverage.** Who can read, three modes, Premium via `InvitedReaders`, tokenVersion bump, hash cleared, revalidation, marker: Task 6. Reader gets in (handshake for every role, state cookie, auto-accept, site session on `/me`, 7 days, no-access page with **Use a different account**, `noindex`, name only): Tasks 2, 7, 8. Enforcement edge then every route, `host` in the RSC context, memoised role query, direct cloud-host calls: Tasks 1, 3, 7 and the Enforcement map. Password sites: members without the password and **Sign in** on the password page: Tasks 1, 2, 4 (`dbg.12`). Comments: commenter gate, same-origin, account name, disabled composer, moderation unchanged: Task 9. Invites: four roles, default viewer on private sites, cap 50, email names the role, readers land on the site: Task 8. Dashboard: role badges exist, readers get **Open site**, admin/editor views unchanged, Settings > Access shows Who can read, lapsed banner for the owner: Tasks 6, 8. CLI/MCP/REST unchanged except the contract enum (Task 5). Migration 3 and defaults (Task 5), one-deploy argument and rollback in their sections. Docs, changelog with screenshot, beads: Tasks 11, 12. `d46q` items 1 and 2 folded into Task 8; the race stays on the bead. Out of scope as the spec says: request-access, per-page visibility, GitHub-derived access, the #1374 reply.
- **Deviations from the spec, each one line.** The site cookie is issued to any signed-in account and only identifies (the spec said `canReadSite` in `authorize`); needed for the no-access page's identity and matches "the cookie only identifies the user". The middleware does not verify the cookie at the edge; the lookup route does it (it has the site id and the database) and returns `viewerRole`, still one fetch per request. **Use a different account** goes through NextAuth's own sign-out page because its `callbackUrl` may not point at a site host. The lapsed banner is for `MEMBERS` sites only; on a lapsed `PASSWORD` site the password still works. `user.getSites` lists readers (the dashboard card needs them); REST and MCP lists do not. Auto-accept at sign-in covers viewer and commenter invites only (the spec's "click the invite link, sign in, read"); editor and admin invites keep the explicit Accept because `authorize` can be started by any page.
- **Review (2026-12-07, Opus) applied.** B1 (handshake stays on the starting host, `markCustomDomainLive` from `/_login`, e2e seeds `customDomainLiveAt` for both states) in Tasks 2, 4, 10. B2 (commenter gate inside `authorizeAnnotationWrite`, status route, test) in Task 9. S1 (session only on app hosts) in Task 1. S2 (rollback keeps the enum value; script is the fallback) in Rollback and Task 5. S3 (preview database, skew) in the migration section and Task 13 Step 0. S4 (`nav.tsx`, `PublishAccess`) and S5 (reader-only auto-accept after `state`) in Task 8. S6 (`isRestricted` before the role query) in Task 3. S7 ("Signed in as" on the password page) moved into 2a, Task 2. Nits N1 to N10 applied; none rejected. Not adopted from S2: the Neon-branch rehearsal, because agents have no production database access; CI's `prisma migrate deploy` on its fresh database is the rehearsal.
- **Step scan.** Every code step names its file, signature and the spec's values; copy is fixed in Global Constraints; tests are names with their assertion in a comment.
- **Type consistency.** `SiteViewer`, `SiteViewerCache`, `getSiteViewer(siteId, headers, opts)` (Task 1) are used with those names in Tasks 2, 3, 7, 9; `SITE_PATHS`, `stateCookieName` (Task 2) in Tasks 3, 7; `setReadAccess` input `{ id, mode, password? }` (Task 6) in Task 10's e2e; `acceptInviteRow` returning `siteUrl` (Task 8) in the invite page, banner and `authorize`; `authorizeVisitorComment` (Task 9) in both annotation routes; `isMembersOnly` (Task 5) in Tasks 6, 7, 8, 9; `INVITABLE_ROLES` four values (Task 8) in the panel and the zod input.
- **Review Focus.** Each of the five lines names its pinning test and task.
- **Proportion.** Code blocks are interfaces, test names and SQL; bodies are left to the implementer. About the spec's length for the PR 2 sections plus the recon rows it must map.
