# ADR 0008: Password protection scope and enforcement

**Status**: Accepted

## Context

Flowershow supports password-protected sites (`privacyMode = 'PASSWORD'`). The access control must cover:

1. **Rendered pages** — Next.js pages served at extension-free URLs
2. **Raw source files** — files served at extension-suffixed URLs (e.g. `/notes.md`, `/image.png`) as described in ADR-0007

A complicating factor: Next.js image optimization (`/_next/image`) fetches images **server-side**, without the visitor's browser cookie. A hard cookie requirement on image requests would break image optimization for password-protected sites.

## Decision

### What is protected

Password protection covers **all content** on a site — rendered pages and raw source files alike. A visitor without a valid session token cannot read any content, regardless of how they construct the URL.

### Session mechanism

On successful password entry, the server issues an HMAC-signed JWT cookie (`site_access_{siteId}`) scoped to the site. The JWT is verified against a site-specific key derived from `siteId` and `tokenVersion`. Changing the password increments `tokenVersion`, which invalidates all existing sessions without a token blacklist.

### Two-layer enforcement

Access is enforced at two independent layers:

**Layer 1 — middleware (browser traffic)**

- **Image extensions** (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`) bypass the password gate and are rewritten directly to the raw handler. The raw handler issues a short-lived presigned URL (5 min) so the asset is time-limited even without cookie verification.
- **All other file extensions** (`.md`, `.pdf`, `.html`, `.csv`, etc.) go through `ensureSiteAccess` *before* being rewritten to the raw handler. An invalid or missing cookie redirects the browser to `/_login?returnTo=...`.
- **Extension-free URLs** (rendered pages) always go through `ensureSiteAccess`.

**Layer 2 — raw route handler (direct API calls)**

`/api/` routes skip the middleware password gate entirely (the middleware returns immediately for all `/api/` paths). The raw handler therefore performs its own cookie verification for password-protected sites:

- **Image files**: issue a presigned URL regardless (no cookie check — required to support the Next.js image optimizer).
- **HTML files**: verify the cookie first, then proxy the content. HTML cannot use a presigned redirect because browsers would download rather than render it.
- **All other files**: verify the cookie; return `401` if missing or invalid.

This provides defense in depth: browser traffic is caught at the middleware and redirected to login; direct API calls are caught at the handler and rejected with `401`.

### Why presigned URLs for images instead of cookie verification

Requiring a cookie for image requests would break Next.js image optimization (`/_next/image`), which fetches images server-side without the visitor's cookie. Presigned URLs embed time-limited authorization in the URL itself, allowing the optimizer to fetch images without a cookie while ensuring the URL expires quickly (5 minutes).

## Consequences

- Images on password-protected sites are accessible to anyone who obtains a presigned URL within its 5-minute window. This is an acceptable trade-off to preserve image optimization.
- The raw handler must select `tokenVersion` from the database (in addition to `id` and `privacyMode`) to verify session cookies.
- Direct `/api/raw/` calls to non-image files on password-protected sites return `401`, not a login redirect — callers are expected to handle this programmatically.
- Password changes immediately invalidate all existing visitor sessions via `tokenVersion` increment.

## Amended 2026-12: images are gated; restricted files stream

The image exemption above is withdrawn. The reason: it let anyone fetch a protected site's images (and images extracted from converted Word documents) at raw URLs with no cookie, and "only invited people" access (PR 2) cannot tolerate that.

- Images are gated like every other file: the middleware no longer rewrites image extensions to `/api/raw` before the password gate, and the raw handler (including `/_derived/...` images) requires the access cookie for every file on a restricted site, returning `401` without it.
- Restricted files stream through `/api/raw` from storage with `Cache-Control: private, max-age=300`, `X-Content-Type-Options: nosniff` and a sandbox CSP (not for PDFs), instead of a presigned redirect.
- Presigned URLs remain only for restricted video and audio files (browsers need byte ranges, which streaming does not support) and files over 20 MB, where proxying through the app is too costly.
- Pages on restricted sites render images unoptimized (`unoptimized` on `next/image`, via the site context), so the browser, which has the cookie, fetches them directly instead of the cookie-less image optimizer.

The "Why presigned URLs for images" section and the first consequence above describe the superseded design.

## Amended 2026-12: a third mode, and members pass the gate by signing in

`privacyMode` now has three values: `PUBLIC`, `PASSWORD` and `MEMBERS` (Only invited people). `isRestricted` in `lib/privacy-mode.ts` is true for both restricted modes and is the single "not public" check; `isMembersOnly` is the one `MEMBERS`-specific check. Everything this ADR says about "password-protected" sites applies to both restricted modes, with these changes:

- **Who passes the gate.** On `PASSWORD`, a valid visitor cookie (the JWT above) or a signed-in site member of any role (viewer, commenter, editor, admin, owner) passes. On `MEMBERS`, only a signed-in member passes; the password route answers 400 because there is no password. The member identity comes from the site cookie or the account session through `getSiteViewer` (`lib/site-viewer.ts`), and the role is derived per request (ADR 0016 amendment).
- **Two layers unchanged.** The middleware still gates browser traffic (redirecting to `/_login`), and the raw handler, search proxy, feeds and `llms.txt` still verify independently (`hasSiteAccess`), now admitting a reader as well as a visitor-cookie holder. The 2026-12 amendment above (images gated, restricted files stream) applies to `MEMBERS` unchanged.
- **Sign-in page.** `/_login` on a `MEMBERS` site shows the site name and a **Sign in** link only; a signed-in account that cannot read sees a no-access message and **Use a different account**, never its email (the page is on the site's origin). On a `PASSWORD` site the password form stays, with the same **Sign in** link under it.
- **Giscus is off on `MEMBERS`** (it cannot check who may read); annotations remain, limited to commenters and above (ADR 0016 amendment).
- **Setting the mode.** `site.setReadAccess` (owner or admin) replaces `setPasswordProtection`. `PASSWORD` and `MEMBERS` need a paid plan; `PUBLIC` never does, so a lapsed site can always be opened up. The bucket marker (ADR 0018) is written for both restricted modes.

## Amended 2026-12-22: the sign-in page shows two ways in

The gate is unchanged. On a `PASSWORD` site, `/_login` now shows the password and the invite as two equal panels, "I have the password" and "I've been invited", because either one is enough and nobody needs both. The link on both restricted modes reads **Sign in or sign up**: account login creates an account for a new address, which only gets in if that address was invited.
