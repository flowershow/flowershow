# Infrastructure: where things run

## Cloudflare

- The `flowershow.app` zone, the R2 bucket `flowershow-cloud` (served at `r2.flowershow.app`) and Flowershow's Workers all live on the **Datopian** Cloudflare account.
- **The sync and processing worker (`apps/cloudflare-worker`) deploys itself:** Cloudflare Workers Builds builds every push to `main` and deploys it to `flowershow-markdown-worker-production`. So merging a PR puts its worker changes in production within a few minutes, with no manual step. The result is the check "Workers Builds: flowershow-markdown-worker-production" on the commit (`gh api repos/flowershow/flowershow/commits/<sha>/check-runs`).
- The other Workers (such as `apps/r2-gate-worker`) have no such check, so assume they are deployed by hand with `wrangler`.
- Agents can also deploy, tail and roll back Workers themselves with `wrangler`, using the Datopian account id and a Workers-capable API token from the shared secrets (`CLOUDFLARE_DATOPIAN_ACCOUNT_ID` and `CLOUDFLARE_DATOPIAN_WORKERS_API_TOKEN`; never print them), run through `dotenvx run` as the global agent instructions describe.
- The existing `CLOUDFLARE_DATOPIAN_DNS_EDIT_API_TOKEN` is DNS-only: it can read the zone and DNS records but not Workers routes, KV or R2.

## Vercel

- The app (`apps/flowershow`) is deployed on Vercel. Agents have no Vercel access, so a new production env var needs Rufus or Ola. Prefer designs that need no new env vars (config lives in code).
- **PR preview builds share one preview database, separate from production** (seen on 2026-11-09, PR #1534). Every preview build runs `prisma migrate deploy` on it, so a migration is applied there as soon as its PR is pushed. After that, don't rename or edit its `migration.sql`: every preview build, on every PR, would then fail with P3009. Add a new migration instead.
