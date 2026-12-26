# Set up a site end to end from the CLI or API

**Bead:** flowershow-wup. **Issue:** #1394 (carries over #1376). **Goal:** an agent can go from nothing to a live site on its own domain with `fl` or the REST API, and no dashboard clicks. Two steps stay with a person because they are consent: installing the GitHub App (GitHub's own screen) and paying.

**What exists today.** All three jobs are written, but as tRPC mutations that need a browser session (`site.update` with `customDomain`, `site.connectGitHub`, `stripe.createCheckoutSession`). The work is to share that logic with token-authenticated REST routes and add `fl` commands. No schema changes, no new env vars.

**Common rules**

- Contract first (`packages/api-contract`), bearer token auth, writes are owner-only (as in the dashboard).
- Errors are `{ error: <code>, message }` plus a link where a person must act. Existing codes are reused: `premium_required`, `site_exists`, `rate_limited`.
- Every new command takes `--json`: one object on stdout with `ok`, and on failure `error` (message, as `fl --json` already does) and `code` (the server's code). Everything else goes to stderr. Exit code 1 on failure.
- Commands never prompt, and running one again converges instead of failing.
- Each leg is its own PR off `main`, so CI runs on both. Leg 2 is on a second branch, `feat/cli-create-from-github`.

## Leg 1: custom domain

| CLI | API |
| --- | --- |
| `fl domain set <domain> [--name site]` | `PUT /api/sites/id/{siteId}/domain` `{ domain }` |
| `fl domain status [--name site]` | `GET /api/sites/id/{siteId}/domain` |
| `fl domain remove [--name site]` | `DELETE /api/sites/id/{siteId}/domain` |

All three return the same shape, so an agent can set, create the DNS records, then poll:

```json
{
  "siteId": "cm…",
  "domain": "docs.example.com",
  "status": "pending_dns",
  "message": "Add the DNS records below, then check again.",
  "verified": true,
  "dnsConfigured": false,
  "live": false,
  "url": "https://docs.example.com",
  "records": [
    { "type": "CNAME", "name": "docs", "host": "docs.example.com", "value": "384ef….vercel-dns-016.com.", "purpose": "routing", "required": true }
  ]
}
```

- `status`: `none` | `pending_verification` (someone must add the TXT record) | `pending_dns` | `active` | `error`.
- `records` lists everything needed in one go: the TXT ownership record when Vercel asks for one, the A or CNAME record, and for an apex or `www` domain the optional record for its twin. Values come from Vercel's recommendation, with the dashboard's fallbacks.
- `live` means a page has been opened through the domain since it was last saved (`customDomainLiveAt`). Domains behind a proxy such as Cloudflare always look misconfigured to Vercel (lifeitself.org does today). A verified, live domain that resolves somewhere is therefore `active` even then, and `message` says it looks proxied. Before the first visit, `message` says to open the address once, because polling alone never makes it live.
- `url` is the address that works now: the domain once it is live, the Flowershow address until then. The other site routes (`POST` and `GET /api/sites`, `GET /api/sites/id/{id}`) return the domain too early today and get the same rule.
- Setting the same domain again retries Vercel but keeps `live`. The dashboard still resets it on purpose, so an owner can undo a stuck redirect.
- If Vercel refuses the domain, the previous domain is restored and the call fails, instead of reporting success.
- Errors: 400 `invalid_domain`, 403 `premium_required` with `upgradeUrl`, 409 `domain_in_use`, 502 `domain_refused`, 403 `forbidden`, 404 `not_found`.

**Shared code.** Move the dashboard's domain save out of `site.update` into `lib/custom-domain.ts` and call it from both places. This also fixes faults the dashboard has now:

1. A domain another site uses gives a raw database error. It becomes a clear "already in use".
2. `www.example.com` can be claimed while another site has `example.com`. Removing it then deletes both from Vercel, which takes the other owner's site down. The twin now counts as in use too.
3. `Example.com` is saved as typed and never matches a request. Domains are lowercased.
4. Changing `www.example.com` to `example.com` adds the pair to Vercel and then removes the same pair as the "old" domain, which takes the site down. Only names the site no longer uses are removed.
5. Site delete and plan lapse remove a domain and its twin from Vercel without checking whether another site holds one of them. All removals go through one helper that checks first.

Claims and removals of one apex/`www` pair take the same advisory lock, so they can't interleave.

**Not in scope:** proving the domain reaches us before marking it live (flowershow-zp4f), and reclaiming a domain someone else claimed first (until then `domain_in_use` points at support).

## Leg 2: create a site from a GitHub repo

| CLI | API |
| --- | --- |
| `fl create --from-github owner/repo [--branch b] [--root-dir d] [--name n]` | `POST /api/sites/github` `{ repository, branch?, rootDir?, name? }` |
| (the server does the check) | `GET /api/user/github-installations` |

- The repo must be covered by a GitHub App installation linked to the caller. The check and the token both use that installation, so nobody can reach a repo through someone else's. Repo names match case-insensitively, as on GitHub, compared in code: Prisma's case-insensitive match treats `_` as a wildcard and could pick `my-repo` for `my_repo`.
- `branch` defaults to the repo's default branch and `name` to the repo name.
- Everything is checked before anything is created. The site is then created already connected, account plans are applied, and the first sync starts.
- Not covered: 409 `github_app_not_installed` when no installation exists for that owner, 409 `github_repo_not_granted` when one does but leaves this repo out or is suspended. Both carry `installUrl`, our own `/api/github-app/install`, which links the installation to the Flowershow account signed in there. The agent shows the link and runs the same command again.
- **Fix needed first:** finishing the install for an already linked installation deletes and recreates its repository rows. Sites point at those rows with `ON DELETE SET NULL`, so every other site on that installation silently stops syncing. The callback, and the dashboard's refresh, will update rows in place and delete only repos that are gone.
- That route sends a signed-out person to `/login` and forgets where they were going. It will bring them back to the install.
- Running it again: the same name, repo, branch and folder returns the existing site with `created: false` and starts a sync, which also repairs a first run whose sync failed or a lost installation link. Without `--branch` the stored branch counts as a match. Two identical runs at once give one site. The same name with anything else is 409 `site_exists`. It never connects an existing site, because the first sync would replace its content.
- Other errors: 400 `invalid_repository`, `invalid_root_dir`, `branch_not_found`, 429 `rate_limited`, 502 `github_unavailable` (nothing was created), 502 `sync_failed` (the site exists, run it again).

Creating the site moves from `POST /api/sites` into `lib/create-site.ts`, used by both routes.

## Leg 3: Premium (design only, stops for Rufus)

**Most of this is already solved.** Every site an account owns is Premium while the account is on Unlimited or Ultra, or has a plan granted by hand, and both create routes apply that straight away. On such an account `fl create` then `fl domain set` works with no upgrade step. What is missing is the account on the Free plan.

**Recommended: return a Stripe Checkout link; never charge.**

- `fl upgrade [--name site] [--plan premium|unlimited|ultra] [--interval month|year] --json`, over `POST /api/billing/checkout` `{ plan, interval, siteId? }`, returns `{ checkoutUrl, plan, interval, amount, currency, expiresAt }`. Already covered: `{ alreadyPremium: true, via }` and no link.
- `GET /api/billing/plan` says what the account has. The agent polls it, or the site's `plan`, after the person pays.
- The person sees the price on Stripe's page and presses Subscribe. That is the explicit confirmation. The API has no way to charge.
- `premium_required` errors from leg 1 then point at this command.
- It reuses the dashboard's two checkout mutations, moved into a shared function with the same guards. Two guards change: a Stripe idempotency key per site, plan, interval and time window, so asking twice gives the same link; and the per-site check blocks any subscription that isn't over (`isLiveSiteStatus`), not only `active` ones. Two links for *different* plans could still both be paid, so links expire after 30 minutes.
- Built and tested in Stripe test mode only.

**Option B: charge a saved card.** Fully hands-off, but a leaked or misused token could spend money, and "the person confirmed" would rest on the agent's word. Banks can also demand a 3-D Secure check, which needs a browser anyway. Per-site Premium buyers have no account-level Stripe customer to charge either. Not recommended.

**Option C: build nothing.** Enough if the only user is an account that already has a plan. Free accounts would still need the dashboard once.

**Decision for Rufus:** go with the checkout link? And should `fl upgrade` default to per-site Premium or to Unlimited?

## MCP server

The REST handlers can be called in-process like today's tools, so these are thin wrappers for a later PR:

- **Expose:** `create-site-from-github` (returns `installUrl` when a person must act), `set-domain`, `domain-status`, and with leg 3 `get-upgrade-link`.
- **Leave out:** removing a domain and anything that charges. They are rare, and a chat misreading is costly.
- Today's only OAuth scope covers creating and publishing sites. Domains and billing links go beyond what people agreed to, so they need a new scope and fresh consent.

## Testing

- Unit tests for the shared libraries and each route (auth, ownership, plan, conflicts, idempotency, every error code). Existing dashboard tests must still pass.
- Go tests against the fake API for each command, in both text and `--json` output.
- Domain status is tested with real Vercel responses, taken from the public `/api/domain/{domain}/verify` route.
- **Can't be tested before merge:** adding a domain to Vercel happens only in production. After merge, set and remove a spare domain on a throwaway Premium site.
