# Private sites: every way to read a published site (recon, 2026-12-05)

Facts from the code at `e747c050` (main, after #1585), gathered for [[2026-12-05-private-sites-roles-and-read-access-design]]. Paths are under `apps/flowershow/` unless they start with `apps/` or `packages/`. "Gated" means the visitor-password gate for `privacyMode = PASSWORD`. Nothing here is a proposal; the design doc decides what changes.

## Two facts that shape everything

- **`/api/*` never meets the middleware gate.** The matcher sends `/api/:path*` to a CORS-only branch (`middleware.ts:17-57`), so every `/api/*` route is reachable on any host with any `user/project` and must enforce access itself.
- **Site hosts have no account session.** The NextAuth cookie lives on `.flowershow.app`; on `*.flowershow.me` and custom domains the tRPC context (`trpc/server.ts:23-28`) has `session: null`. `hasSiteAccess` (`lib/site-access.ts:45-74`) passes there only on the visitor cookie `site_access_<id>`; its `isSiteOwner` bypass only ever fires on the cloud host.

## Routes that serve content

Select column: **gate** = `siteGateSelect`, **access** = `siteAccessSelect` (`lib/site-access.ts:18-37`), **3-field** = inline `{privacyMode, tokenVersion, userId}`, **FULL** = whole Site row via `include`.

| # | Path | Handler | Gated today | Cache | Select |
|---|---|---|---|---|---|
| 1 | Host lookup the middleware makes on every request: `GET /api/sites/{_subdomain\|_domain\|anon\|user}/{name}` | `app/api/sites/[username]/[projectname]/route.tsx:14-178` | Public by design. Returns `id, subdomain, customDomain, projectName, privacyMode, tokenVersion, user.username, anonymous`. Owners and editors with a bearer token get extended data. | `cache: 'no-store'` from the middleware (`middleware.ts:475-487`) | `internalSiteSelect` (`lib/db/internal.ts:5-34`) |
| 2 | Rendered pages, rewritten to `/site/<user>/<project><path>` or `/site/_domain/<host><path>` (`middleware.ts:288-295, 353-356`) | `app/(public)/site/[user]/[project]/[[...slug]]/page.tsx`, `layout.tsx` | **Yes, twice**: `ensureSiteAccess` in the middleware, then `assertSiteAccess` in every tRPC read the page makes | Dynamic render; data via tRPC `unstable_cache` (60 s, tags `<siteId>…`), read only after the gate passes | `fullSiteSelectWithTokenVersion` (`server/api/routers/site.ts:109-197`), trimmed by `narrowSiteForCaller` |
| 3 | Password form `/_login` → `/site-access/...` (`middleware.ts:243-249, 311-313`) | `app/(public)/site-access/[user]/[project]/page.tsx` | Before the gate on purpose. Branding comes from **ungated** `site.getSiteBranding` (line 109); logo fetched via `/api/raw` | Dynamic | `internalSiteSelect`, `loadProtectedCardSource` |
| 4 | Unlock `POST /api/sites/id/{id}/login` | `.../login/route.ts:27-77` | n/a. bcrypt; sets JWT cookie `site_access_<id>`, aud = siteId, key `SHA256(secret:siteId:tokenVersion)` (`lib/site-hmac-key.ts`), 7 days | none | `internalSiteSelect` |
| 5 | `POST .../logout` | `.../logout/route.ts` | n/a | none | narrow |
| 6 | Raw files `/<path>.<ext>` → `/api/raw/<user>/<project>/<path>` (`middleware.ts:587-630`). Images rewritten **before** the gate (254-261, 316-323), other extensions **after** (280-286, 344-350). Also callable directly at `/api/raw/...` on any host | `app/api/raw/[username]/[projectName]/[[...path]]/route.tsx` | **Partial.** Non-images: `hasSiteAccess` → 401 (113-121). **Images (`png jpg jpeg gif svg webp`) are never gated**: always a fresh 5-minute presigned URL (177-184). HTML is proxied on the site's own host only | Public sites: 302 to `NEXT_PUBLIC_S3_BUCKET_DOMAIN/<siteId>/main/raw/<path>?v=<sha>` | `rawSiteSelect` = access + routing fields |
| 6a | `custom.css` | same, `serveCustomCss` (273-347) | Gated as a non-image | ETag; no CDN cache when PASSWORD | same |
| 6b | Word-document images `/_derived/<path>/<sha>/imageN.ext` | same, `serveDerivedAsset` (220-271) | **No** (image types only) | 1 year immutable on public sites | same |
| 6c | **The bucket domain itself**, `r2.flowershow.app/<siteId>/main/raw/<path>` (production value of `NEXT_PUBLIC_S3_BUCKET_DOMAIN`; checked 2026-12-05 by following a raw-image redirect) | Cloudflare R2 custom domain, no code | **No gate.** ADR 0013: "Every uploaded file is stored in R2 and served publicly from r2.flowershow.app". One bucket (`flowershow-cloud`), one key layout, for every site including PASSWORD ones. `siteId` is public (row 1). Previously public URLs also stay in the CDN cache after a site switches to PASSWORD | CDN | n/a |
| 7 | View as Markdown, copy as Markdown (`page.tsx:930-938`) | row 6 | As row 6. `showAiLinks` is false on PASSWORD sites | | |
| 8 | Converted `.docx` pages | `getBlob` + `getBlobContent` → `fetchDerivedMarkdown` (`site.ts:1800`) | Yes (tRPC) | 60 s | 3-field |
| 9 | `/llms.txt`, after the gate (`middleware.ts:397-411`) | `app/api/llms/[user]/[project]/route.ts` | **Yes**: own-host redirect, then `hasSiteAccess` → 404 (70-77). Generated text is never produced for PASSWORD or anonymous sites | `private, no-store` on PASSWORD | inline incl. `configJson` |
| 10 | `llms-full.txt` | | Does not exist | | |
| 11 | `/rss.xml` | `app/api/rss/[user]/[project]/route.ts` | **Yes** (72-83) | none | **FULL** (`include: { user, blobs }`) |
| 12 | `/sitemap.xml` (per site) | `app/api/sitemap/[user]/[project]/route.ts` | **Yes** (55-66) | none | **FULL** (`include: { user, _count }`) |
| 13 | Root `my.flowershow.app/sitemap.xml` | `app/sitemap.ts` | **No privacyMode filter**: lists `<site>/sitemap.xml` for every subdomain site, PASSWORD ones included (URLs only) | `noStore()` | URL fields |
| 14 | `/robots.txt`, **before** the gate (`middleware.ts:236-238, 299-301`) | `app/api/robots/[hostname]/route.ts` | **No**: serves a published `robots.txt` to anyone | none | `{id}` |
| 15 | Social card `/_og[/<slug>]`, **before** the gate (`middleware.ts:263-269, 326-332`) | `app/api/og/[user]/[project]/[[...slug]]/route.tsx` | By design no gate. PASSWORD sites: DB config only, no page, slug forced to `/` (62-85). Only when `SOCIAL_CARDS_ENABLED=true` | 1 year immutable when `v` matches | **FULL** (`include: { user }`) |
| 16 | **Search (Typesense)** | Indexed by the worker (`apps/cloudflare-worker/src/queue-consumer.js:919-950`: `title, content` = full body, `path, description, authors, date, tags`), one collection per site named `<siteId>`. Queried **from the browser** with `NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY` (`lib/typesense-client.ts`, `components/public/search-modal.tsx:166-168`), a key with `documents:search` on **all** collections (`.env.example:95`) | **No.** Indexing ignores `privacyMode` and `enableSearch`; anyone with the public key and a `siteId` can search a PASSWORD site's full text. `enableSearch` only shows or hides the UI (`layout.tsx:243-244`) | Typesense | n/a |
| 17 | Site tree, sidebar | tRPC `getSiteTree` (`site.ts:1210`) | Yes | 60 s, tags `[id, id-sitemap]` | gate |
| 18 | Tags pages | `getTagIndex` (2547), `getPagesByTag` (2595) | Yes | 60 s | 3-field |
| 19 | Listings, bases, `<List>`, post footer | `lib/listing/query.ts:96`, `lib/listing/authors.ts:173`, `lib/post/hosts.ts`, `lib/post/footer.ts` (direct Prisma inside an already gated render); client `<List>` uses `getListComponentItems` (`site.ts:1320`) | Indirectly / yes | 60 s | gate / blob selects |
| 20 | Graph view, backlinks | `getGraphData` (2399), `getBacklinks` (2352) | Yes | 60 s | 3-field |
| 21 | Changelog pages | `getChangelogEntries` (1427) | Yes | 60 s | gate |
| 22 | Transclusion | `lib/render-page-content.tsx:238-308` → `getBlobByPath`, `getBlobContent` | Yes | 60 s | 3-field |
| 23 | Owner handshake `/_flowershow/owner/{signin,callback,me,signout}` | `middleware.ts:437-467`; `app/api/sites/id/[siteId]/owner/*` | Before the gate (so the handshake works). `me` returns `{isOwner}` only | `no-store` | `siteAuthzSelect(uid)` |
| 24 | Annotations read `GET /api/sites/id/{id}/annotations?path=` | `.../annotations/route.ts` → `openPage` (`lib/annotations/server.ts:120-145`) | **Yes** (`hasSiteAccess`). DTOs include the **quoted page text** of each selector (`lib/annotations/dto.ts:30-33`) | none | `annotationSiteSelect` |
| 24a-d | Annotation writes, bulk, settings, tRPC | `write-gate.ts`, `http.ts`, `routers/annotation.ts` | Visitor writes behind `openPage`; the rest manager-only | | |
| 25 | Publish status `GET /api/sites/id/{id}/status` | `.../status/route.ts:23-180` | **Partial**: anonymous callers get coarse status; failing file paths are hidden on PASSWORD sites only (163-178) | none | `{id, privacyMode, …siteAuthzSelect}` |
| 26 | REST `GET /api/sites`, `GET /api/sites/id/{id}` | | Bearer + `siteRole`; metadata only | none | narrow |
| 27 | `/api/sites/id/{id}/files` | | POST and DELETE only; **no REST route lists or reads files** | | |
| 28 | `POST /api/sites/claim/preview` | | Claim token (anonymous sites) | | |
| 29 | MCP `list-files`, `read-file` | `lib/mcp/deps.ts:340-381` | `assertCanManage` (owner or Premium editor) | none | `siteAuthzSelect` |
| 30 | CLI (`apps/cli`) | `internal/api/client.go:311-562` | **No pull or download command**; sync diffs for managers only | | |
| 31 | Cloudflare worker | `apps/cloudflare-worker/src/worker.js` | Serves no content; only `/sync`, `/start-finalizer`, `/health`. Pushes content into Typesense (row 16) | | |
| 32 | Analytics | Flowershow Umami skipped on PASSWORD sites (`components/public/flowershow-analytics.tsx:14`); owner-configured Umami still injected; dashboard analytics behind cloud login | | |
| 33 | Background jobs, email | No Inngest; no email template carries page content | | |
| 34 | Anonymous sites | Cannot be password-protected (`setPasswordProtection` needs `canManageSite` + Premium) | | |

## tRPC public procedures (`server/api/routers/site.ts`)

All 21 content reads call `assertSiteAccess` **before** their `unstable_cache` read (`getCustomStylesheet`, `getSiteChromeFile`, `getConfig`, `getSiteTree`, `getListComponentItems`, `getChangelogEntries`, `getBlob`, `getBlobByPath`, `getBlobContent`, `getAuthors`, `getPermalinksMapping`, `getPermalinks`, `getAllBlobPaths`, `getImageDimensionsMap`, `getBacklinks`, `getGraphData`, `getTagIndex`, `getPagesByTag`). Exceptions: `get` / `getAnonymous` / `getByDomain` / `getMany` trim with `narrowSiteForCaller` rather than throw, and **`getSiteBranding` (1074) has no gate** and returns `{title, logo, favicon}` from `config.json`.

## Contract security today (`packages/api-contract/src/routes/`)

- `webhooks.ts`: sitemap, og, robots, llms all `security: []`. `/api/raw` and `/api/rss` are not in the contract.
- `anonymous.ts`: site lookup `[{bearerToken},{}]`; login and logout `[]`.
- `annotations.ts`: list `[{bearerToken},{}]`; create `[]`; replies and status `[{bearerToken},{siteOwnerCookie},{}]`; bulk and settings manager-only.
- `site-owner.ts`: callback, me, signout open; authorize `sessionCookie`.

## Middleware gate today

Order on a subdomain host (`middleware.ts`): `/robots.txt` (236) → owner paths (240) → `/_login` (243) → image raw files (254) → `/_og*` (263) → **`ensureSiteAccess`** (271) → `sitemap.xml`, `rss.xml`, `llms.txt` (275) → other raw files (280) → pages (288). Custom domains follow the same order (299-356). `ensureSiteAccess` (489-508) passes unless `privacyMode === 'PASSWORD'`, then verifies `site_access_<id>` with `siteKeyBytes(id, tokenVersion)`; otherwise 307 to `/_login?returnTo=`. Setting a password increments `tokenVersion` (`site.ts:595`), which invalidates every cookie; disabling does not.

## Site-host identity today (`lib/site-owner-session.ts`)

Owner handshake: site host `/_flowershow/owner/signin` → cloud `/api/sites/id/<id>/owner/authorize` (account session + `canManageSite`) → site host `/_flowershow/owner/callback` sets `__Host-fs_site_owner`: HS256 JWT, `sub` = userId, `aud` = `site-owner:<siteId>`, `host` claim, 7 days, HttpOnly, Lax, no Domain, key domain-separated from the password-gate key. `getSiteManagerFromRequest` re-checks `canManageSite` on every use. Used only by annotations (`lib/annotations/http.ts:132-155`) and `owner/me`; **it does not bypass the visitor password** (`flowershow-dbg.12`).

## Caching

All data caches are `unstable_cache` with `revalidate: 60` and tags `<siteId>` plus suffixes (`-css`, `-branding`, `-config`, `-sitemap`, `-<dir>-catalog`, `-<dir>-changelog`, `-<slug>`, `-<path>`, `-authors`, `-permalinks`, `-blob-paths`, `-image-dimensions`); annotations (`annotations-site-config`), listings, posts and analytics tag `[siteId]`. No `'use cache'`, no `cacheTag()`, no `export const revalidate`. `revalidateTag` callers: `app/api/internal/revalidate/route.ts` (worker), `site.ts:490, 548, 686, 2149, 2349`, `annotations/settings/route.ts:75`, `lib/mcp/deps.ts:166`. `setPasswordProtection` does not revalidate; safe because the gate runs before every cache read. Images are optimized in production only (`next.config.mjs:24-32`, `unoptimized` off-production).

## Entitlements

`getEntitlements(site)` (`lib/entitlements.ts:66-79`) is pure: `plan === PREMIUM` → `isPaid`, `features` = `PREMIUM_FEATURES` (CustomDomain, NoBranding, Search, PasswordProtection, CustomHead, PageScripts, CustomFooter, CustomNavbar). Checked via `isFeatureEnabled` (`lib/feature-flags.ts:10-15`). Account plans are dark on every deployment (`ACCOUNT_PLANS_LIVE`, `lib/account-plans.ts:13-22`).

## Pre-existing gaps (password sites, today)

1. **Search**: full page text of PASSWORD sites is searchable by anyone holding the public client key and a `siteId` (row 16). High.
2. **Bucket domain**: every file of a PASSWORD site is fetchable at `r2.flowershow.app/<siteId>/main/raw/<path>` given the path (row 6c). High.
3. **Images and derived images** at raw URLs are open (rows 6, 6b; ADR 0008 trade-off for the image optimizer).
4. **Small**: `robots.txt` content (14), `getSiteBranding` title, logo and favicon, root `sitemap.xml` listing PASSWORD sites (13), `status` coarse data (25), `getMany` and row 1 exposing `id` and `tokenVersion`.
5. Full Site rows still loaded on `/api/rss`, `/api/sitemap`, `/api/og` after #1585 (egress, not access).
