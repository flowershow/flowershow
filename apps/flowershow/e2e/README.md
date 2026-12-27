# E2E Tests

End-to-end tests using [Playwright](https://playwright.dev/) against a running local dev server.

## Prerequisites

- Local dev server running (`pnpm dev`)
- Database and MinIO running (via Docker Compose)
- The app must run with `SOCIAL_CARDS_ENABLED=true` for `social-preview.spec.ts` (generated social cards are off by default)
- `/etc/hosts` entries for the custom-domain sites so they resolve locally:

  ```
  127.0.0.1 e2e-premium.flowershow.local
  127.0.0.1 e2e-password-premium.flowershow.local
  127.0.0.1 e2e-members.flowershow.local
  ```

  These hosts must **not** be subdomains of `NEXT_PUBLIC_SITE_DOMAIN` (`localhost:3000`),
  or the middleware routes them through the subdomain branch and the custom-domain
  tests 404. Override them with `E2E_CUSTOM_DOMAIN` /
  `E2E_PASSWORD_CUSTOM_DOMAIN` / `E2E_MEMBERS_CUSTOM_DOMAIN` if needed.

## Running tests

```bash
# Full run: seed DB → run tests (all browser projects) → teardown
pnpm test:e2e

# Run a single spec file (seeds first, cleans up after)
npx playwright test frontmatter

# Run a single spec file against data that is already there (see "setup only" below)
npx playwright test --project=chromium --no-deps frontmatter

# Run links-and-embeds against the free site only
npx playwright test --project=chromium --no-deps links-and-embeds

# Run links-and-embeds against the premium custom-domain site only
npx playwright test --project=custom-domain --no-deps links-and-embeds

# Run the list block / layout: list / post page specs against the listings demo site only
npx playwright test --project=listings --no-deps listings

# Capture listing screenshots into test-results/listing-screenshots/ (skipped unless set)
LISTING_SCREENSHOTS=1 npx playwright test --project=listings --no-deps listings-screenshots

# Run the site roles spec (editor / admin / owner on the dashboard host) only
npx playwright test --project=site-roles --no-deps

# Run the members-only site specs (subdomain and custom domain) only
npx playwright test --project=members-site --project=members-custom-domain --no-deps

# Run setup only (seed data — seeds free, premium, password-protected and listings sites).
# Without --no-deps the teardown follows and removes the data again.
npx playwright test --project=setup --no-deps

# Run teardown only (clean up seeded data)
npx playwright test --project=teardown
```

## Project structure

```
e2e/
├── fixtures/        # Markdown/MDX content seeded into DB + MinIO
│   ├── test-site/      # free, premium and password sites
│   ├── listings-demo/  # listings site (list blocks, layout: list, zero-config blog/posts, compact/people/featured/grouping, post pages in post-demo/)
│   └── static-mdx/     # static-mdx site (MDX text in the HTML)
├── helpers/
│   ├── seed.ts      # Seed/teardown logic, shared base-URL constants
│   ├── auth.ts      # signInAs(context, user): next-auth session cookie; CLOUD host
│   └── trpc.ts      # trpcMutation(page, path, input): call tRPC as the signed-in user
├── specs/           # Test files
├── setup.ts         # Playwright setup project (runs seed)
└── teardown.ts      # Playwright teardown project (runs cleanup)
```

## How setup works

The Playwright config defines eleven projects:

1. **setup** — seeds the free site, the premium custom-domain site, the password-protected site, the password-protected custom-domain site, the two members-only sites, the listings demo site, the static-mdx site, and the roles site (Premium, no content, with two admins and an editor). Both password sites are Premium and have the roles editor as an editor (`resetPasswordSiteMembers`); the second roles admin is a member of the roles site only, so it is the "signed in, not a member" account. The premium site's custom domain is seeded live, the password custom-domain site's not live
2. **chromium** — runs every spec (except the `password-protection*`, `listings*`, `static-mdx` and `site-roles` specs) against the free subdomain site (`e2e-test-site-test-user.localhost:3000`)
3. **custom-domain** — runs `links-and-embeds.spec.ts` and `rss.spec.ts` against the premium site (`e2e-premium.flowershow.local:3000`), which is served as a real custom domain
4. **password-protection** — runs `password-protection.spec.ts` against the password-protected site (`e2e-password-site-test-user.localhost:3000`); it also covers the site's images (no cookie, 401), `robots.txt` (`Disallow: /`), the root sitemap (restricted sites left out), `llms.txt` and the sign-in page (noindex, no description, no open redirect), and an editor signing in with an account instead of the password. Search is covered by unit tests, not e2e
5. **password-custom-domain** — runs `password-protection-custom-domain.spec.ts` against the password-protected custom-domain site (`e2e-password-premium.flowershow.local:3000`); regression coverage for the login redirect loop fixed in `04b2128c`, and signing in with an account instead of the password: the handshake (custom domain → `cloud.flowershow.local` → back) for an editor, a subdomain cookie that does not carry over to the custom domain, lock-out on the next request after removal, a signed-in non-member told so, and a safe **Sign in** link. The seed leaves this custom domain not live (`customDomainLiveAt` null); the first `/_login` on it marks it live, which authorize needs before it sends a code there. The spec runs in order in one worker (`mode: 'default'`) because its tests share that flag and the site's members
6. **listings** — runs `listings*.spec.ts` against the listings demo site (`e2e-listings-test-user.localhost:3000`), seeded from `fixtures/listings-demo/` with worker-encoded app paths (spaces and non-ASCII). `listings-screenshots.spec.ts` skips itself unless `LISTING_SCREENSHOTS` is set; CI captures it only on a manual `workflow_dispatch` run with `listing_screenshots: true` and uploads the `listing-screenshots` artifact. Check fixture changes locally first with `pnpm preview:listings:demo` (no database: renders every fixture URL through the real listing code)
7. **site-roles** — runs `site-roles.spec.ts` on the dashboard host (`NEXT_PUBLIC_CLOUD_DOMAIN`, default `cloud.flowershow.local:3000`): editors cannot reach settings, members or analytics, nor invite, change roles or change settings through tRPC or REST; admins cannot change or remove other admins, set the custom domain or delete the site; the owner can demote an admin. Each test resets the roles site's members first (`resetRolesSiteMembers`)
8. **members-site** — runs `members-site.spec.ts` against the members-only site on its subdomain (`e2e-members-site-test-user.localhost:3000`): Premium, `privacyMode: 'MEMBERS'`, with a viewer and a commenter as members (`resetMembersSiteMembers`). Anonymous readers are sent to a **This site is private** sign-in page (no password, noindex, not in the sitemap); a signed-in non-member (the roles editor) confirms on cloud authorize and lands on the no-access page, which never shows the email; the viewer reads pages, raw files and privately cached images, cannot comment (**Ask for commenter access**) and is locked out on the next request after removal; the commenter's note carries the account name; the owner switches who can read, and a stranger is refused on the very next load. In order, in one worker
9. **members-custom-domain** — runs `members-site-custom-domain.spec.ts` against the members-only site on its live custom domain (`e2e-members.flowershow.local:3000`): no redirect loop, a viewer signs in through the **Continue** confirm (a custom domain always asks), and a subdomain cookie does not open the custom domain
10. **static-mdx** — runs `static-mdx.spec.ts` against the only seeded site on the list in `lib/mdx-static-sites.ts` (`e2e-static-mdx-test-user.localhost:3000`)
11. **teardown** — deletes seeded data. It is the setup project's `teardown`, so it runs last, also when tests fail

Using `--project=chromium --no-deps` skips the setup and teardown projects, running only the browser tests against whatever data is already in the DB.

## In CI

`.github/workflows/e2e.yml` splits the suite over parallel jobs with `--shard`. Each shard has its own machine, database, storage and dev server, and seeds its own data; `e2e` is the one result that says whether all of them passed. Each shard uploads its report as `playwright-report-<n>`.

A new project must not depend on other test projects: Playwright runs dependencies in full on every shard. Tests that rely on an earlier test in the same file need `mode: 'default'` or `'serial'`, or a shard can start halfway through.

## Shared constants

Since the subdomain migration, every site is reached at its own host, so specs
target paths directly (no `/@user/project` prefix). The base URL for each project
is set in `playwright.config.ts` from constants in `./helpers/seed.ts`:

```ts
import {
  FREE_SITE_BASE_URL,        // http://e2e-test-site-test-user.localhost:3000
  PREMIUM_SITE_CUSTOM_DOMAIN, // e2e-premium.flowershow.local:3000
  PASSWORD_SITE_BASE_URL,     // http://e2e-password-site-test-user.localhost:3000
  LISTINGS_SITE_BASE_URL,     // http://e2e-listings-test-user.localhost:3000
} from "../helpers/seed";
```

`links-and-embeds.spec.ts` and `rss.spec.ts` import `test` from `./helpers/fixtures.ts`,
which exposes a `basePath` fixture option (defaulting to `''`). It exists so those
specs can prefix paths if a project ever needs it; all projects currently set
`basePath = ''`, so paths are used as-is.
