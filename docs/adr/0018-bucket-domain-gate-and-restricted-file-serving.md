# ADR 0018: Bucket-domain gate and restricted file serving

**Status**: Accepted (2026-12)

## Context

Password protection (ADR 0008) gated pages and the app's own routes, but several paths around the gate still leaked a protected site's content:

- [ADR 0013](0013-user-content-on-r2-is-served-sandboxed.md) serves every uploaded file from `r2.flowershow.app`, and the bucket's other public URL (`r2.dev`) did the same. A file is at `https://r2.flowershow.app/<siteId>/main/raw/<path>`, and `siteId` is public (it appears in page markup and API responses), so anyone who knew a path could fetch a protected site's files with no password.
- Search ran in the browser against Typesense with a public key that could query every site's collection, so one visitor could read the indexed text of protected sites.
- Images were exempt from the cookie check (ADR 0008): anyone could get a 5-minute presigned URL for a protected site's image.
- The sign-in page followed an unchecked `returnTo`, and `robots.txt`, the root sitemap, site branding and social previews exposed protected sites' titles and descriptions.

## Decision

1. **A gate Worker on the bucket hostname** (`apps/r2-gate-worker`). It fronts `r2.flowershow.app`, returns 404 for everything under `<siteId>/` except `assets/` (so `main/` and the `<branch>/raw/*` objects old syncs left) when the marker object `_restricted/<siteId>` exists in the same bucket (the Worker never serves anything under `_restricted/`). `<siteId>/assets/*` (logos, favicons) stays public for every site. It also sends the CORS headers a public bucket does. The Worker looks the marker up with its existing R2 binding and caches the verdict for about a minute per isolate; if the lookup fails it returns 503 (fail closed). The Worker sets the ADR 0013 headers (`nosniff`, and the sandbox CSP unless the file is a PDF) itself. The bucket's `r2.dev` URL must be switched off, because it bypasses the Worker.
2. **The app writes a marker object per restricted site.** The marker is an empty object `_restricted/<siteId>`, outside `<siteId>/` so that emptying a site's directory (a `rootDir` change) cannot drop it, written with the S3 credentials the app already has (no new env var). `setPasswordProtection` writes the marker first when protection is turned on; if the database write then fails the site simply stays gated and the drift is logged (no compensating delete, which could open an already-protected site). When protection is turned off, the database is written first and a failed marker delete reverts it. `scripts/sync-restricted-site-markers.ts` reconciles the markers with the database.
3. **Search goes through a same-origin proxy.** The browser posts to `/_search/multi_search` on the site host. After the password gate, the request is rewritten to an app route that checks site access, builds the Typesense request from an allowlist (collection fixed to the site's, no client-supplied filters or keys) and queries with `TYPESENSE_SEARCH_API_KEY`, a search-only key (it falls back to the admin key with a warning while unset). The public Typesense key (`NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY`) is removed from the app and must be deleted in Typesense.
4. **Images are gated and restricted files stream from the app** as set out in the "Amended 2026-12" section of [ADR 0008](0008-password-protection-scope-and-enforcement.md): `Cache-Control: private, max-age=300`, `nosniff` and the sandbox CSP (not for PDFs); video, audio and files over 20 MB use a 5-minute presigned redirect; pages on restricted sites render images unoptimized so the browser, which has the cookie, fetches them itself.
5. **Details are withheld.** The sign-in page validates `returnTo`, shows only the site name and is `noindex`. `robots.txt` is `Disallow: /` for restricted sites, the root sitemap lists public sites only, branding returns only the title and social previews carry no description. `isRestricted` in `lib/privacy-mode.ts` is the single "not public" check.

## Consequences

- The Worker holds the ADR 0013 headers for the bucket hostname. The Cloudflare Transform Rules from that ADR can stay (the Worker overwrites them with the same values) or be removed once the Worker's headers are verified.
- Public sites are served through the Worker too, so a Worker outage affects every file on the bucket domain. Public files keep edge caching through the Worker's Cache API; the Worker checks the marker before its cache. R2 is strongly consistent, so the only staleness is the Worker's 60-second cache of each site's verdict: a newly restricted site's files can be served from the bucket domain for up to that long to someone who already knows the site id and a path.
- **Caching caveat.** The Worker keeps each object's own `Cache-Control` when its `max-age` is an hour or less (uploads use `max-age=0` or `300, must-revalidate`) and otherwise serves `public, max-age=3600` (derived objects are stored as a year, `immutable`), for this reason: the Next image optimizer keeps an optimized copy for the upstream `max-age`, so one hour bounds how long an image fetched while a site was public stays available. A browser, shared proxy or the optimizer that fetched a file while the site was public can keep serving it until its TTL runs out. Only files fetched before the switch are affected. We keep `public` because the Cache API does not store `private` responses. Pages crawled while the site was public stay in search engines until they are recrawled.
- Markers of deleted sites are left in place deliberately (fail closed); the reconciliation script only removes markers for sites that exist and are PUBLIC.
- A site synced from a public GitHub repository is still public there; the gate only controls Flowershow's copy.
- Search has one more hop (browser, app, Typesense), and restricted files up to 20 MB are proxied through the app instead of a redirect, trading some bandwidth and latency for access control.
- Rollout: before merge, deploy the Worker with `wrangler` (an agent can), run the reconciliation script and verify with `curl` (including CORS). After the app deploy: delete the old public Typesense key first (the proxy falls back to the admin key), then create the search-only key and set `TYPESENSE_SEARCH_API_KEY`, and switch off `r2.dev` (these last steps need a human with Typesense, Vercel and Cloudflare dashboard access). Steps are in `apps/r2-gate-worker/README.md`.

## Amended 2026-12 (private sites PR 2)

The marker `_restricted/<siteId>` is written for every restricted mode, `PASSWORD` and `MEMBERS` alike: `setReadAccess` calls `setSiteRestricted(id, isRestricted(mode))`, so a change between the two restricted modes leaves the marker in place and only a switch to `PUBLIC` deletes it.
