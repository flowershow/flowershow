# ADR 0018: Bucket-domain gate and restricted file serving

**Status**: Accepted (2026-12)

## Context

Password protection (ADR 0008) gated pages and the app's own routes, but several paths around the gate still leaked a protected site's content:

- [ADR 0013](0013-user-content-on-r2-is-served-sandboxed.md) serves every uploaded file from `r2.flowershow.app`, and the bucket's other public URL (`r2.dev`) did the same. A file is at `https://r2.flowershow.app/<siteId>/main/raw/<path>`, and `siteId` is public (it appears in page markup and API responses), so anyone who knew a path could fetch a protected site's files with no password.
- Search ran in the browser against Typesense with a public key that could query every site's collection, so one visitor could read the indexed text of protected sites.
- Images were exempt from the cookie check (ADR 0008): anyone could get a 5-minute presigned URL for a protected site's image.
- The sign-in page followed an unchecked `returnTo`, and `robots.txt`, the root sitemap, site branding and social previews exposed protected sites' titles and descriptions.

## Decision

1. **A gate Worker on the bucket hostname** (`apps/r2-gate-worker`). It fronts `r2.flowershow.app`, returns 404 for `<siteId>/main/*` when the site id is a key in a Workers KV namespace, and serves everything else. `<siteId>/assets/*` (logos, favicons) stays public for every site. If KV is unreachable it returns 503 (fail closed). The Worker sets the ADR 0013 headers (`nosniff`, and the sandbox CSP unless the file is a PDF) itself. The bucket's `r2.dev` URL must be switched off, because it bypasses the Worker.
2. **The app pushes the restricted set to KV.** `setPasswordProtection` writes the site id to KV first when protection is turned on; if the database write then fails the site simply stays gated and the drift is logged (no compensating delete, which could open an already-protected site). When protection is turned off, the database is written first and a failed KV write reverts it. In production it fails closed: without the namespace id and `CLOUDFLARE_API_TOKEN` it refuses to change protection. `scripts/sync-restricted-sites-kv.ts` reconciles KV with the database.
3. **Search goes through a same-origin proxy.** The browser posts to `/_search/multi_search` on the site host. After the password gate, the request is rewritten to an app route that checks site access, builds the Typesense request from an allowlist (collection fixed to the site's, no client-supplied filters or keys) and queries with `TYPESENSE_SEARCH_API_KEY`, a search-only key (it falls back to the admin key with a warning while unset). The public Typesense key (`NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY`) is removed from the app and must be deleted in Typesense.
4. **Images are gated and restricted files stream from the app** as set out in the "Amended 2026-12" section of [ADR 0008](0008-password-protection-scope-and-enforcement.md): `Cache-Control: private, max-age=300`, `nosniff` and the sandbox CSP (not for PDFs); video, audio and files over 20 MB use a 5-minute presigned redirect; pages on restricted sites render images unoptimized so the browser, which has the cookie, fetches them itself.
5. **Details are withheld.** The sign-in page validates `returnTo`, shows only the site name and is `noindex`. `robots.txt` is `Disallow: /` for restricted sites, the root sitemap lists public sites only, branding returns only the title and social previews carry no description. `isRestricted` in `lib/privacy-mode.ts` is the single "not public" check.

## Consequences

- The Worker holds the ADR 0013 headers for the bucket hostname. The Cloudflare Transform Rules from that ADR can stay (the Worker overwrites them with the same values) or be removed once the Worker's headers are verified.
- Public sites are served through the Worker too, so a Worker outage affects every file on the bucket domain. Public files keep edge caching through the Worker's Cache API; the Worker checks KV before its cache, but KV propagation takes up to about a minute, so a newly restricted site's files can be served from the bucket domain for that long to someone who already knows the site id and a path.
- **Caching caveat.** Bucket-domain responses are `public` (1 hour, or 1 year immutable for `?v=` URLs), and the Next image optimizer caches optimized images. A browser, shared proxy or the optimizer that fetched a file while the site was public can keep serving it until its TTL runs out. Only files fetched before the switch are affected. We keep `public` because the Cache API does not store `private` responses. Pages crawled while the site was public stay in search engines until they are recrawled.
- A site synced from a public GitHub repository is still public there; the gate only controls Flowershow's copy.
- Search has one more hop (browser, app, Typesense), and restricted files up to 20 MB are proxied through the app instead of a redirect, trading some bandwidth and latency for access control.
- Rollout needs a human with Cloudflare and Vercel access. Before merge: create the KV namespace, commit its id (`wrangler.toml` and `RESTRICTED_SITES_KV_NAMESPACE_ID`) and set `CLOUDFLARE_API_TOKEN` in Vercel. After merge: deploy the Worker, run the reconciliation script, verify with `curl`, create the Typesense search-only key and set `TYPESENSE_SEARCH_API_KEY`, delete the old public key, and switch off `r2.dev`. Steps are in `apps/r2-gate-worker/README.md`.
