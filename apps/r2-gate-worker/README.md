# r2-gate-worker

**Deploy with `wrangler` against the Datopian Cloudflare account** (account id in `wrangler.toml`); agents can do this, see `docs/agents/infrastructure.md` on `main`. The first version went live on 6 December 2026. Changing Cloudflare dashboard settings (bucket CORS, `r2.dev`, Transform Rules) still needs a human.

A Cloudflare Worker that fronts `r2.flowershow.app` (bucket `flowershow-cloud`). Before it, every uploaded file was public at `https://r2.flowershow.app/<siteId>/main/raw/<path>`, including files of password-protected sites, and `siteId` is public. The Worker:

- serves public sites' objects as before, with the sandbox headers from [ADR 0013](../../docs/adr/0013-user-content-on-r2-is-served-sandboxed.md) (`X-Content-Type-Options: nosniff`, and the sandbox `Content-Security-Policy` unless the file is a PDF);
- returns 404 (`Cache-Control: no-store`) for everything under `<siteId>/` except `assets/` (including `main/` and the `<branch>/raw/*` objects old syncs left) when the marker object `_restricted/<siteId>` exists in the same bucket (the app writes and deletes it; the Worker never serves anything under `_restricted/`);
- serves `<siteId>/assets/*` (logos, favicons) for every site;
- returns 503 if the marker lookup fails (fail closed), answers `OPTIONS` with a 204 CORS preflight (no marker check), 405 for other methods, adds the CORS headers a public bucket sends (`Access-Control-Allow-Origin: *`), and supports conditional (304) and range (206) requests.

Paths are decoded once and rejected if they contain empty segments, `.`/`..` or bad percent-encoding, so encoded or doubled-slash variants can't dodge the check.

## One-time setup

There is nothing to create in Cloudflare and no new app env var: the Worker reads the marker through its existing `BUCKET` binding and the app writes it with the S3 credentials it already has.

### Deploy the Worker before merging the app PR

This is safe: today's raw route never sends password sites to the bucket.

1. Check today's bucket CORS first: `curl -sI -H 'Origin: https://example.com' https://r2.flowershow.app/<public-site-id>/main/raw/<path>`. The Worker returns `Access-Control-Allow-Origin: *`, `Access-Control-Expose-Headers: Content-Range, Content-Length, ETag, Accept-Ranges` and answers preflights with `GET, HEAD, OPTIONS`; it must return the same `access-control-*` headers as the bucket does today (narrow the Worker if the bucket's policy is narrower).
2. `pnpm deploy:production`. Because the route is `r2.flowershow.app/*` on zone `flowershow.app`, the Worker takes over from the bucket's custom domain.
3. Run the reconciliation script (`apps/flowershow/scripts/sync-restricted-site-markers.ts`) so every existing restricted site has a marker.
4. Verify with the `curl` checks below, including the CORS one.

### After the app deploy

5. **First** delete the old public Typesense client key (the proxy falls back to the admin key until the new one is set).
6. Then create a Typesense search-only key (`documents:search` on all collections, since each site is its own collection) and set `TYPESENSE_SEARCH_API_KEY` in Vercel.
7. Switch off the bucket's `r2.dev` public URL, otherwise it bypasses the Worker.

The Transform Rules from ADR 0013 can stay (the Worker overwrites them with identical values) or be removed once the Worker's headers are verified.

Staging (`pnpm deploy:staging`) has no route because the staging bucket has no hostname yet.

## Caching and restricting a site

The Worker checks the marker before its own cache. R2 is strongly consistent, so the only staleness is the Worker's per-isolate cache of each site's verdict (60 seconds): a newly restricted site's files can still be served for up to that long to someone who knows the site id and a path. Each object keeps its own `Cache-Control` when it is exactly the upload form `max-age=N, must-revalidate` with N at most an hour (uploads use 0 or 300; the value is client-chosen on presigned uploads, so anything else is not trusted); anything else is served as `public, max-age=3600` (the `?v=` version still busts the CDN on republish). The one-hour cap is deliberate: Vercel's image optimizer keeps an optimized copy for the upstream `max-age`, so one hour bounds how long an image fetched while a site was public stays available via `/_next/image`. A browser or shared proxy that fetched a file while the site was still public can likewise keep it until the TTL runs out. Only files fetched before the switch are affected. We keep `public` because the Cache API does not store `private` responses, so switching would remove edge caching for every public file.

## Verify

```bash
# public site: 200, with nosniff, the sandbox CSP and access-control-* headers
curl -sI -H 'Origin: https://example.com' https://r2.flowershow.app/<public-site-id>/main/raw/<path>
# password site: 404
curl -sI https://r2.flowershow.app/<password-site-id>/main/raw/<path>
# password site's assets: 200
curl -sI https://r2.flowershow.app/<password-site-id>/assets/<logo>
```

## Development

```bash
pnpm test   # runs inside workerd with a local R2 bucket
pnpm lint
pnpm dev    # wrangler dev --local
```
