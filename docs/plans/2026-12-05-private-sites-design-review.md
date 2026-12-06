# Private sites design: independent review (2026-12-05)

Reviewer: fresh Opus subagent with the brief, [[2026-12-05-private-sites-roles-and-read-access-design]] (v1) and [[2026-12-05-private-sites-read-paths]], asked to break the design and verify claims against the code. Recommendation: fix first, then build; no rethink. Each finding below says how v2 of the design handles it.

## A. Access leaks

| # | Severity | Finding (evidence) | v2 |
|---|---|---|---|
| A1 | High | The search proxy would forward user-controlled `multi_search` bodies with the only server key, the **admin** key (`lib/typesense.ts:13`); join filters, `include_fields: $other(*)`, presets and unions reach other collections | Fixed: the route builds the request from an allowlist (`q`, `page`, `per_page`; fixed `query_by`, collection), never forwards the body, and uses a new search-only key |
| A2 | High (verify) | A Worker on `r2.flowershow.app` may drop the ADR 0013 sandbox headers set by Transform Rules, reopening `flowershow-cs0`; the bucket's `r2.dev` URL is not fronted; key decoding must match R2 | Fixed: the Worker sets CSP sandbox and `nosniff` itself; `r2.dev` to be switched off; 404 for unknown ids |
| A3 | Medium | The RSC tRPC context sends only `cookie` (`trpc/server.ts:23-30`); `verifyOwnerToken` rejects a missing host, so members could never be verified in RSC | Fixed: `host` added to the RSC context |
| A4 | Medium | `hasSiteAccess` callers select no `plan` or role; `siteAuthzSelect` has no `role`; a page render makes 10+ gated reads | Fixed: new signature spelled out, one query for plan + caller's role, memoised per request |
| A5 | Medium | Pre-existing open redirect: the password form does `router.replace(returnTo)` unvalidated (`site-login-form.tsx:36-39`); the sign-in page emits the DB description in metadata | Fixed in PR 0: `safeReturnPath`, site name only, `noindex` |
| A6 | Medium | `isRestricted` must not replace the password-only comparisons (`login/route.ts:44`, `site.ts:596`, the password form, the mode branch in `hasSiteAccess`) | Fixed: exceptions listed; test that the visitor cookie never admits on `MEMBERS` |
| A7 | Low-med | Optimizer cache (`/_next/image`, excluded from the matcher) keeps images optimized while public until TTL | Documented as a window (default 60 s) |
| A8 | Low | Giscus posts page titles to a public GitHub discussion | Fixed: giscus off on `MEMBERS` sites |
| A9 | Low | Handshake code not bound to the starting browser (`owner/callback/route.ts:68`): session fixation of a victim's comments to a member's identity | Fixed: state cookie at `signin`, checked at `callback` |
| A10 | Low | Commenter writes by cookie lack the same-origin check the manager path has (`annotations/http.ts:128-136`) | Fixed |
| A11 | Low | Removal is not instant for files already fetched or presigned | Documented |

## B. Role model

| # | Severity | Finding | v2 |
|---|---|---|---|
| B1 | High | Released `fl` 2.11: `IsShared() == (Role == "editor")` (`apps/cli/internal/api/client.go:42`); after the migration admins would read as owned and a bare name could sync into someone else's site (`cmd/site_resolve.go:37-41`) | Fixed: `role` keeps `owner \| editor`; new `access` field carries the full role; test pins it |
| B2 | Medium | Deleting `canManageSite` misses direct comparisons (`lib/site-auth.ts:47`, lookup route line 98, `mcp/deps.ts:335`, `user.ts:93-104`) and three `members: { some: { userId } }` queries that would admit viewers; the "63 call sites" count was wrong (about 30 in 17 files) | Fixed: all listed, queries filter by publishing roles, grep test for stale literals, count corrected |
| B3 | Medium | Pending invites keep their role after the inviter is demoted; "admins remove anyone but the owner" contradicted "only the owner removes an admin" | Fixed: inviter ceiling checked at accept; admins act below admin only |
| B4 | Low-med | `role @default(EDITOR)` on both tables grants publishing when a path forgets the role | Fixed: default `VIEWER` |
| B5 | Low | Re-inviting an existing member silently drops the invite (`site-member.ts:147-151`) | Fixed: refused at create, points to the role dropdown |
| B6 | Low | `lapsed` from `plan === 'PREMIUM'`, not `getEntitlements` | Fixed: `isPaid` |
| B7 | Low | Data migration at build time hands `ADMIN` rows to the still-running old client | Fixed: separate deploy after PR 1 |
| B8 | Low | Editors publish `config.json` (head, analytics, annotations), so "config is admin-only" holds for dashboard settings only | Stated in design and docs |
| B9 | Low | `/me` returning `isOwner` would show moderation UI to viewers | Fixed: returns the role |

## C. Regressions

| # | Severity | Finding | v2 |
|---|---|---|---|
| C1 | High | Old `fl` clients (B1) | Fixed |
| C2 | Medium | A pull-model Worker that fails closed makes every public asset depend on the app being up, and adds app and Neon load per colo | Fixed: push model (KV written by the mutation, reconciliation script); the Worker never calls the app |
| C3 | Medium | Dashboard-uploaded logos and favicons live at `<siteId>/assets/` on the bucket domain (`site.ts:744-750`); blocking the whole prefix breaks them | Fixed: gate `<siteId>/main/*` only; `assets/` stays public (branding) |
| C4 | Medium | Unoptimized images on restricted sites cost a lookup and a fresh presigned URL each, defeating the browser cache; 10+ `next/image` components | Fixed: raw route streams with `private, max-age=300`; one image wrapper |
| C5 | Low | The proxy must not change `enableSearch` semantics; relative path for custom domains | Stated |

## D. UX

| # | Severity | Finding | v2 |
|---|---|---|---|
| D1 | Medium | No way to switch accounts from "no access" | Fixed: **Use a different account** |
| D2 | Medium | Invite-to-reading path is long; a pending invitee going straight to the site gets "no access" | Fixed: `authorize` auto-accepts a pending invite for the verified email; accept sends readers to the site |
| D3 | Low | Doc claimed a viewer gets 403 from `fl`; the lookup route returns "Site not found" | Doc corrected |
| D4 | Low | `safeReturnPath` must also block the new path prefix; new reader accounts get the welcome email; 20-member cap small for readers; warn about public GitHub repos and crawled pages | Prefix added; cap 50; docs warnings; welcome email accepted |

## E. Weight

| # | Finding | v2 |
|---|---|---|
| E1 | Separate `/reader` endpoint is a second fetch per request | Fixed: role returned by the existing site lookup, cookie and host forwarded |
| E2 | Pull plus cache in the Worker | Fixed: KV push |
| E3 | Playwright per recon row × callers × hosts is heavy | Fixed: Playwright for pages, raw, images, sign-in; route tests for `/api/*` |
| E4 | Builder would guess: editors' Annotations tab, commenter author name, `isRestricted` exceptions, search allowlist and key, Worker key prefixes, `hasSiteAccess` data and memoisation, cookie rename | All specified in v2 (cookie name unchanged) |
