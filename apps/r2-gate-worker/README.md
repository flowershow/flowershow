# r2-gate-worker

**Deploying this needs Rufus or Ola (Cloudflare account access).** Nothing here has been deployed or created in Cloudflare yet.

A Cloudflare Worker that fronts `r2.flowershow.app` (bucket `flowershow-cloud`). Before it, every uploaded file was public at `https://r2.flowershow.app/<siteId>/main/raw/<path>`, including files of password-protected sites, and `siteId` is public. The Worker:

- serves public sites' objects as before, with the sandbox headers from [ADR 0013](../../docs/adr/0013-user-content-on-r2-is-served-sandboxed.md) (`X-Content-Type-Options: nosniff`, and the sandbox `Content-Security-Policy` unless the file is a PDF);
- returns 404 (`Cache-Control: no-store`) for everything under `<siteId>/` except `assets/` (including `main/` and the `<branch>/raw/*` objects old syncs left) when `siteId` is a key in the `RESTRICTED_SITES` Workers KV namespace (the app writes that namespace);
- serves `<siteId>/assets/*` (logos, favicons) for every site;
- returns 503 if KV is unreachable (fail closed), answers `OPTIONS` with a 204 CORS preflight (no KV check), 405 for other methods, adds the CORS headers a public bucket sends (`Access-Control-Allow-Origin: *`), and supports conditional (304) and range (206) requests.

Paths are decoded once and rejected if they contain empty segments, `.`/`..` or bad percent-encoding, so encoded or doubled-slash variants can't dodge the check.

## One-time setup

The app fails closed in production: `setPasswordProtection` refuses to change a site's protection unless the KV namespace id and `CLOUDFLARE_API_TOKEN` are set. So do the "Before merge" steps first.

### Before merge to production (Rufus or Ola)

1. `cd apps/r2-gate-worker && pnpm exec wrangler kv namespace create RESTRICTED_SITES --env production`
2. Paste the returned id into `wrangler.toml` (`[[env.production.kv_namespaces]]`) and into `RESTRICTED_SITES_KV_NAMESPACE_ID` in `apps/flowershow/lib/restricted-sites-kv-config.ts`, and commit both.
3. Create a Cloudflare API token with `Workers KV Storage: Edit` scoped to the account and set `CLOUDFLARE_API_TOKEN` in Vercel, **production only**.

### Deploy the Worker before merging the app PR

This is safe: today's raw route never sends password sites to the bucket.

4. Check today's bucket CORS first: `curl -sI -H 'Origin: https://example.com' https://r2.flowershow.app/<public-site-id>/main/raw/<path>`. The Worker returns `Access-Control-Allow-Origin: *`, `Access-Control-Expose-Headers: Content-Range, Content-Length, ETag, Accept-Ranges` and answers preflights with `GET, HEAD, OPTIONS`; it must return the same `access-control-*` headers as the bucket does today (narrow the Worker if the bucket's policy is narrower).
5. `pnpm deploy:production`. Because the route is `r2.flowershow.app/*` on zone `flowershow.app`, the Worker takes over from the bucket's custom domain.
6. Run the reconciliation script (`apps/flowershow/scripts/sync-restricted-sites-kv.ts`) so every existing restricted site is in the namespace.
7. Verify with the `curl` checks below, including the CORS one.

### After the app deploy

8. **First** delete the old public Typesense client key (the proxy falls back to the admin key until the new one is set).
9. Then create a Typesense search-only key (`documents:search` on all collections, since each site is its own collection) and set `TYPESENSE_SEARCH_API_KEY` in Vercel.
10. Switch off the bucket's `r2.dev` public URL, otherwise it bypasses the Worker.

The Transform Rules from ADR 0013 can stay (the Worker overwrites them with identical values) or be removed once the Worker's headers are verified.

Staging (`pnpm deploy:staging`) has no route because the staging bucket has no hostname yet. If you deploy it, create its own namespace first (`wrangler kv namespace create RESTRICTED_SITES --env staging`) and paste the id into `[[env.staging.kv_namespaces]]`.

## Caching and restricting a site

The Worker checks KV before its own cache, but KV propagation takes up to about a minute, so a newly restricted site's files can still be served for that long to someone who knows the site id and a path. Every object is served with `Cache-Control: public, max-age=3600` (no `immutable`, also for `?v=` URLs; the `?v=` version still busts the CDN on republish). One hour is deliberate: Vercel's image optimizer keeps an optimized copy for the upstream `max-age`, so one hour bounds how long an image fetched while a site was public stays available via `/_next/image`. A browser or shared proxy that fetched a file while the site was still public can likewise keep it until the TTL runs out. Only files fetched before the switch are affected. We keep `public` because the Cache API does not store `private` responses, so switching would remove edge caching for every public file.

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
pnpm test   # runs inside workerd with local R2 and KV
pnpm lint
pnpm dev    # wrangler dev --local
```
