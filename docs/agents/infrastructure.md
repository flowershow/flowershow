# Infrastructure: where things run

## Cloudflare

- The `flowershow.app` zone, the R2 bucket `flowershow-cloud` (served at `r2.flowershow.app`) and Flowershow's Workers all live on the **Datopian** Cloudflare account.
- Agents deploy, tail and roll back Workers themselves with `wrangler`, using the Datopian account id and a Workers-capable API token from the shared secrets (`CLOUDFLARE_DATOPIAN_ACCOUNT_ID` plus the token named there; never print them), run through `dotenvx run` as the global agent instructions describe.
- The existing `CLOUDFLARE_DATOPIAN_DNS_EDIT_API_TOKEN` is DNS-only: it can read the zone and DNS records but not Workers routes, KV or R2.

## Vercel

- The app (`apps/flowershow`) is deployed on Vercel. Agents have no Vercel access, so a new production env var needs Rufus or Ola. Prefer designs that need no new env vars (config lives in code).
