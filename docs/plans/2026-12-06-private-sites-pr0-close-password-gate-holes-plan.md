# Private sites PR 0: close the password-gate holes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make "password-protected" cover everything a visitor can fetch: search, the bucket domain, images, the sign-in page, robots, the root sitemap, branding and status, so that "only invited people" (PR 2) can build on a gate with no holes.

**Architecture:** One `isRestricted(privacyMode)` helper replaces the `=== 'PASSWORD'` checks that mean "not public". Search moves behind a same-origin `/_search` proxy that builds the Typesense request itself. A new Cloudflare Worker (`apps/r2-gate-worker`) fronts `r2.flowershow.app` and 404s `<siteId>/main/*` for site ids listed in a Workers KV namespace, which the app writes when a site's privacy changes. Images lose their gate exemption; restricted sites stream files from R2 through `/api/raw` with private caching and render images unoptimized.

**Tech Stack:** Next.js 15 app router, tRPC, Prisma, Typesense (`typesense` 2.x server client, `typesense-instantsearch-adapter`), Cloudflare Workers (wrangler 4, `@cloudflare/vitest-plugin`, R2 and KV bindings), Vitest, Playwright, `@flowershow/api-contract`.

**Spec:** `docs/plans/2026-12-05-private-sites-roles-and-read-access-design.md` ("What the recon changed", "Closing the holes (PR 0)"), facts in `docs/plans/2026-12-05-private-sites-read-paths.md`, review in `docs/plans/2026-12-05-private-sites-design-review.md`. Bead `flowershow-dbg.19`.

## Global Constraints

- Nothing a visitor can fetch from a `PASSWORD` site without the visitor cookie may contain site content: no file bytes, no page text, no search hits, no page titles. Site name, `robots.txt` (`Disallow: /`) and a 404 are the only answers.
- Public sites keep today's behaviour byte for byte where this plan does not say otherwise: image optimizer on, redirects to `r2.flowershow.app` with `?v=<sha>`, `robots.txt` content, search results.
- `isRestricted(privacyMode)` is `privacyMode !== 'PUBLIC'`. It replaces every `=== 'PASSWORD'` or `!== 'PASSWORD'` that means "not public". The four password-specific checks keep the literal: `app/api/sites/id/[siteId]/login/route.ts:44` (bcrypt), `server/api/routers/site.ts:596-609` (`setPasswordProtection` writes), `components/dashboard/form/site-password-form.tsx`, and the `PASSWORD` branch inside `lib/site-access.ts` `hasSiteAccess`. The layout's logout button (`layout.tsx:396`) also stays `PASSWORD`-only (there is no password to log out of otherwise).
- The search proxy never forwards a client body or query string to Typesense. It builds the request from an allowlist (`q`, `page`, `per_page`) and fixed server values; collection is always the resolved site's id.
- The Worker never calls the app. KV key = `siteId`, value `"1"`. Missing key = public. A KV read error = 503 for that request.
- The Worker sets ADR 0013 headers on every response it serves: `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'` unless the object's content type is `application/pdf`.
- Restricted sites' files streamed through `/api/raw` carry `Cache-Control: private, max-age=300`, `X-Content-Type-Options: nosniff`, and the same sandbox CSP as above (except PDFs). Files over `RAW_STREAM_MAX_BYTES = 20 * 1024 * 1024` get today's 5-minute presigned redirect instead, after the cookie check.
- New secrets are env vars (`TYPESENSE_SEARCH_API_KEY`, `CLOUDFLARE_API_TOKEN`); everything else (account id, KV namespace id, header values) is a constant in code.
- REST changes go through `packages/api-contract` first; `pnpm turbo build --filter=@flowershow/api-contract` after.
- Markdown is never hard-wrapped. Every commit message ends with `Claude-Session: https://claude.ai/code/session_01KA2bCrwGhhUgN1xSWKca5r`.

## Review Focus

1. **A `/_search` body with `filter_by: "$other(id:*)"`, `preset`, `union` or a second `searches[]` entry naming another collection**: only `q`, `page`, `per_page` survive and the collection is this site's id. Pinned by `builds a Typesense request from the allowlist only` (Task 3).
2. **A bucket URL for a restricted site with an encoded or doubled slash** (`/%63…/main/raw/x.md`, `//siteId/main/raw/x.md`): the Worker decodes once, splits on `/`, and 404s. Pinned by `restricted site: encoded id and double slash are still blocked` (Task 6).
3. **`/_next/image?url=/photo.png` on a password site** (optimizer, no cookies): the gate redirects the fetch to `/_login`, the optimizer fails, and the page never asked for it because images render unoptimized. Pinned by `restricted image behind the gate: anonymous redirected, cookie streams privately` (Task 5).
4. **A site switched back to PUBLIC** while the KV key still exists (write failed): the mutation must have reverted the DB, so the site is still PASSWORD. Pinned by `setPasswordProtection reverts the DB when the KV write fails` (Task 7).
5. **A published `robots.txt` on a password site**: `Disallow: /` wins over the published file. Pinned by `restricted site: Disallow even with a published robots.txt` (Task 8).

---

## File map

| File | Responsibility |
|---|---|
| `apps/flowershow/lib/privacy-mode.ts` (new) | `isRestricted` |
| `apps/flowershow/lib/privacy-mode.test.ts` (new) | predicate test and the source-grep test for stray `'PASSWORD'` comparisons |
| `apps/flowershow/lib/safe-return-path.ts` (new) | `safeReturnPath` moved out of `site-owner-session.ts` so the client form can import it |
| `apps/flowershow/app/api/search/[user]/[project]/route.ts` (new) | gated Typesense proxy |
| `apps/flowershow/lib/search-proxy.ts` (new) | pure request builder for the proxy |
| `apps/flowershow/lib/typesense-client.ts` | adapter pointed at `/_search` on the current origin |
| `apps/flowershow/middleware.ts` | `/_search` rewrite after the gate; image rewrites removed from before the gate |
| `apps/flowershow/app/api/raw/[username]/[projectName]/[[...path]]/route.tsx` | restricted sites: gate everything, stream |
| `apps/flowershow/lib/content-store.ts` | `fetchFileStream` |
| `apps/flowershow/components/public/site-image.tsx` (new) | `next/image` wrapper honouring `unoptimizedImages` from site context |
| `apps/flowershow/components/public/site-context.tsx` | `unoptimizedImages` |
| `apps/flowershow/lib/restricted-sites-kv.ts` (new) | Cloudflare KV writes from the app |
| `apps/flowershow/scripts/sync-restricted-sites-kv.ts` (new) | reconciliation |
| `apps/r2-gate-worker/` (new) | `wrangler.toml`, `src/worker.js`, `test/unit/worker.test.js`, `README.md`, `package.json`, `vitest.config.js` |
| `packages/api-contract/src/routes/search.ts` (new), `openapi.ts`, `schemas.ts` | `searchSite` route |
| `docs/adr/0008-...md`, `docs/adr/0018-bucket-domain-gate.md` (new) | ADR amendment and new ADR |
| `content/flowershow-app/docs/reference/password-protection.md`, `content/flowershow-app/changelog/2026-12-0X-password-protection-covers-everything.md` | docs and changelog |

---

### Task 1: `isRestricted` and the stray-literal test

**Files:**
- Create: `apps/flowershow/lib/privacy-mode.ts`, `apps/flowershow/lib/privacy-mode.test.ts`
- Modify: `apps/flowershow/app/api/sites/id/[siteId]/status/route.ts:163`, `apps/flowershow/app/api/og/[user]/[project]/[[...slug]]/route.tsx:62`, `apps/flowershow/lib/social-preview.ts:66,285`, `apps/flowershow/app/(public)/site/[user]/[project]/[[...slug]]/page.tsx:289,295,320,937`, `apps/flowershow/app/(public)/site/[user]/[project]/layout.tsx:124`, `apps/flowershow/lib/site-analytics/site-analytics.ts:135`, `apps/flowershow/lib/site-analytics/people-by-site.ts` (its `privacyMode` branch), `apps/flowershow/components/public/flowershow-analytics.tsx:14`, `apps/flowershow/app/api/llms/[user]/[project]/route.ts:109` (the "never generate" check), `apps/flowershow/lib/site-access.ts:50` (comment only; the branch stays `PASSWORD`)

**Interfaces:**
- Produces: `export function isRestricted(privacyMode: string | null | undefined): boolean` in `lib/privacy-mode.ts` (edge-safe, no imports).

- [ ] **Step 1: Write the failing tests**

```ts
// lib/privacy-mode.test.ts
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isRestricted } from './privacy-mode';

describe('isRestricted', () => {
  it('is false only for PUBLIC', () => {
    expect(isRestricted('PUBLIC')).toBe(false);
    expect(isRestricted('PASSWORD')).toBe(true);
    expect(isRestricted('MEMBERS')).toBe(true);
    expect(isRestricted(null)).toBe(true);
    expect(isRestricted(undefined)).toBe(true);
  });
});

// Every "is this site not public?" check must go through isRestricted, so a
// third mode (MEMBERS, PR 2) cannot be forgotten at one of them. The password
// itself is checked in exactly these files.
const PASSWORD_LITERAL_ALLOWED = [
  'app/api/sites/id/[siteId]/login/route.ts',
  'server/api/routers/site.ts',
  'components/dashboard/form/site-password-form.tsx',
  'lib/site-access.ts',
  'app/(public)/site/[user]/[project]/layout.tsx', // logout button only
  'lib/privacy-mode.ts',
];
describe('privacyMode literals', () => {
  it("no 'PASSWORD' comparison outside the password-specific files", () => {
    const offenders = sourceFiles(['app', 'lib', 'components', 'server', 'middleware.ts'])
      .filter((f) => !PASSWORD_LITERAL_ALLOWED.some((a) => f.endsWith(a)))
      .filter((f) => !/\.test\.tsx?$/.test(f))
      .filter((f) => /[!=]==?\s*['"]PASSWORD['"]/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
```

`sourceFiles(roots)` walks the given roots under `apps/flowershow/` (resolve from `__dirname/..`) and returns every `.ts`/`.tsx` path. The layout's remaining literal must be only the logout button; the implementer rewrites line 124 to `isRestricted` and checks the test still fails on anything else.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/privacy-mode.test.ts`
Expected: FAIL (module not found, then a non-empty offenders list naming the files in the Modify list).

- [ ] **Step 3: Implement `isRestricted` and replace the comparisons**

`lib/privacy-mode.ts`: the one-line predicate with a doc comment pointing at the test. In each Modify file replace the comparison with `isRestricted(site.privacyMode)` (or `!isRestricted(...)` for the `!==` forms). Rename local variables `isProtected` only where they now mean restricted (keep names elsewhere). In `site-analytics.ts:135` keep the returned `kind: 'password'` string (callers depend on it).

- [ ] **Step 4: Run the tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/privacy-mode.test.ts lib/social-preview.test.ts lib/site-analytics && pnpm exec tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add apps/flowershow/lib/privacy-mode.ts apps/flowershow/lib/privacy-mode.test.ts <modified files>
git commit -m "refactor(privacy): isRestricted replaces PASSWORD comparisons that mean not-public"
```

---

### Task 2: `safeReturnPath` on the sign-in page, name-only metadata, noindex

**Files:**
- Create: `apps/flowershow/lib/safe-return-path.ts`
- Modify: `apps/flowershow/lib/site-owner-session.ts:170-190` (move the function out, `export { safeReturnPath } from './safe-return-path'`), `apps/flowershow/app/(public)/site-access/[user]/[project]/_components/site-login-form.tsx:36-40`, `apps/flowershow/app/(public)/site-access/[user]/[project]/page.tsx:39-73,100-125`
- Test: `apps/flowershow/lib/safe-return-path.test.ts` (move the existing `safeReturnPath` cases from `lib/site-owner-session.test.ts` if there are any; add the ones below), `apps/flowershow/e2e/specs/password-protection.spec.ts`

**Interfaces:**
- Produces: `export function safeReturnPath(raw: string | null | undefined): string` in `lib/safe-return-path.ts`, same behaviour as today plus: it also rejects paths starting with `/_flowershow/site/` (PR 2's alias).

- [ ] **Step 1: Write the failing tests**

```ts
// lib/safe-return-path.test.ts
it('rejects absolute and protocol-relative URLs', () => {
  expect(safeReturnPath('https://evil.example/x')).toBe('/');
  expect(safeReturnPath('//evil.example/x')).toBe('/');
  expect(safeReturnPath('/\\evil.example')).toBe('/');
});
it('keeps a same-site path with query and hash', () => {
  expect(safeReturnPath('/docs/a?x=1#y')).toBe('/docs/a?x=1#y');
});
it('never bounces into either handshake prefix', () => {
  expect(safeReturnPath('/_flowershow/owner/callback')).toBe('/');
  expect(safeReturnPath('/_flowershow/site/signin')).toBe('/');
});
```

```ts
// e2e/specs/password-protection.spec.ts, in 'unauthenticated'
test('sign-in page is noindex and carries no description', async ({ page }) => {
  const res = await page.goto('/_login');
  expect(res?.headers()['x-robots-tag'] ?? '').toContain('noindex');
  await expect(page.locator('meta[name="description"]')).toHaveCount(0);
  await expect(page.locator('meta[property="og:description"]')).toHaveCount(0);
});
```

```ts
// in 'authenticated' (the form posts, then client-side redirect)
test('login form ignores an external returnTo', async ({ page }) => {
  await page.context().clearCookies();
  await page.goto('/_login?returnTo=https%3A%2F%2Fexample.com%2F');
  await page.getByLabel('Visitor password').fill(PASSWORD_SITE_PASSWORD);
  await page.getByRole('button', { name: /enter|submit|sign in/i }).click();
  await page.waitForURL((u) => u.host === new URL(PASSWORD_SITE_BASE_URL).host);
});
```

- [ ] **Step 2: Run the unit test to verify it fails**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/safe-return-path.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

Move the function body into `lib/safe-return-path.ts`, add the second prefix, re-export from `site-owner-session.ts`. In the form: `router.replace(safeReturnPath(returnTo))` when `returnTo` is set. In the page: `generateMetadata` returns `{ title: 'Sign in', robots: { index: false, follow: false } }` plus `buildSocialMetadata` with the site name as title and **no** description; the middleware-set header is not available to a page, so also add `export const headers`? No: set `X-Robots-Tag: noindex` by returning it from the middleware rewrite for `/_login` (`middleware.ts:243-249` and `311-313`: `res.headers.set('X-Robots-Tag', 'noindex')` on the rewrite response). Remove the `<Image>` logo and the `/api/raw` logo URL from the page; show the site name (`siteBranding?.title ?? site.projectName`) as the heading, and an emoji logo only if `isEmoji(logo)`.

- [ ] **Step 4: Run tests**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/safe-return-path.test.ts lib/site-owner-session.test.ts && pnpm exec tsc --noEmit`
Expected: PASS. The e2e tests run in Task 11.

- [ ] **Step 5: Commit**

```bash
git commit -am "fix(site-access): safe returnTo, name-only sign-in page, noindex"
```

---

### Task 3: Search proxy request builder

**Files:**
- Create: `apps/flowershow/lib/search-proxy.ts`, `apps/flowershow/lib/search-proxy.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const SEARCH_QUERY_BY = 'title,description,content';
  export const SEARCH_MAX_PER_PAGE = 20;
  export type ProxySearch = { collection: string; q: string; query_by: string; page: number; per_page: number; highlight_full_fields: string; snippet_threshold: number };
  /** The Typesense multi_search body for `siteId` from an untrusted client body, or null when the body is not usable. Only q, page and per_page are read from the client. */
  export function buildMultiSearch(siteId: string, body: unknown): { searches: ProxySearch[] } | null;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
it('builds a Typesense request from the allowlist only', () => {
  const out = buildMultiSearch('site1', {
    searches: [{
      collection: 'other', q: 'hello', page: 2, per_page: 5,
      filter_by: '$other(id:*)', include_fields: '$other(*)', preset: 'x', query_by: 'secret',
    }],
  });
  expect(out).toEqual({
    searches: [{
      collection: 'site1', q: 'hello', query_by: 'title,description,content',
      page: 2, per_page: 5, highlight_full_fields: 'title,description', snippet_threshold: 30,
    }],
  });
});
it('keeps only the first search and clamps per_page and page', () => {
  const out = buildMultiSearch('s', { searches: [{ q: 'a', per_page: 999, page: 0 }, { q: 'b' }] });
  expect(out?.searches).toHaveLength(1);
  expect(out?.searches[0]).toMatchObject({ per_page: 20, page: 1 });
});
it('rejects a body without a string q', () => {
  expect(buildMultiSearch('s', { searches: [{ q: 1 }] })).toBeNull();
  expect(buildMultiSearch('s', null)).toBeNull();
  expect(buildMultiSearch('s', { searches: [] })).toBeNull();
});
it('caps q at 256 characters', () => {
  const out = buildMultiSearch('s', { searches: [{ q: 'x'.repeat(300) }] });
  expect(out?.searches[0].q).toHaveLength(256);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/search-proxy.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `buildMultiSearch`** per the tests; `page` defaults to 1 (min 1, max 100), `per_page` defaults to 10 (min 1, max `SEARCH_MAX_PER_PAGE`). Pure, no imports.

- [ ] **Step 4: Run tests**

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/flowershow/lib/search-proxy.ts apps/flowershow/lib/search-proxy.test.ts
git commit -m "feat(search): pure allowlisted multi_search builder for the proxy"
```

---

### Task 4: Search proxy route, client adapter, middleware rewrite, contract

**Files:**
- Create: `apps/flowershow/app/api/search/[user]/[project]/route.ts`, `apps/flowershow/app/api/search/[user]/[project]/route.test.ts`, `packages/api-contract/src/routes/search.ts`
- Modify: `packages/api-contract/src/openapi.ts` (register the file), `packages/api-contract/src/schemas.ts` (`SearchProxyBodySchema`, `SearchProxyParamsSchema`), `apps/flowershow/lib/typesense-client.ts`, `apps/flowershow/env.mjs` (add optional `TYPESENSE_SEARCH_API_KEY`; remove `NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY`, `NEXT_PUBLIC_TYPESENSE_HOST/PORT/PROTOCOL` stay for the server client), `apps/flowershow/.env.example`, `apps/flowershow/scripts/test-env` (whatever sets the client key), `apps/flowershow/middleware.ts` (`siteFileRoute` or a new `searchRoute` after the gate on both host branches), `apps/flowershow/lib/typesense.ts` (export a second client `typesenseSearch` using `TYPESENSE_SEARCH_API_KEY ?? TYPESENSE_ADMIN_API_KEY`, logging a warning once when falling back)

**Interfaces:**
- Consumes: `buildMultiSearch` (Task 3), `hasSiteAccess`/`siteAccessSelect` (`lib/site-access.ts`), `isSiteOwnHost`/`redirectToSiteOwnHost` (`lib/site-host.ts`).
- Produces: `POST /api/search/{user}/{project}` (user is `_domain` for custom domains, as in `/api/og`), body `{ searches: [...] }`, response: Typesense multi_search JSON passed through; 401 `{ error: 'unauthorized' }` without access; 404 unknown site; 400 unusable body; 405 non-POST. Site hosts expose it as `POST /_search/multi_search` (the adapter appends `/multi_search` to the node `path`).

- [ ] **Step 1: Write the failing route tests** (mock `prisma`, `hasSiteAccess` and `typesenseSearch.multiSearch.perform` with `vi.mock`, following `app/api/sites/id/[siteId]/status/route.test.ts` or the nearest existing route test for the mocking pattern)

```ts
it('401 on a PASSWORD site without the cookie and never calls Typesense', ...)   // hasSiteAccess -> false
it('forwards only the built request for an allowed caller', ...)               // expect perform called with buildMultiSearch(site.id, body) and header-free
it('404 for an unknown site', ...)
it('400 for a body with no searches', ...)
it('passes the Typesense response body through unchanged with no-store', ...)   // Cache-Control: private, no-store
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/flowershow && pnpm vitest run --project=unit "app/api/search"`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

Route: resolve the site with the three `where` forms used by `/api/og` (custom domain, `anon`, user), `select: siteAccessSelect`; `hasSiteAccess(site, site.id, { session: null, headers: req.headers })` → 401; `buildMultiSearch` → 400 on null; `typesenseSearch.multiSearch.perform(built, {})`; return `NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } })`. Export `runtime = 'nodejs'`.

Client (`lib/typesense-client.ts`, `'use client'`): node = `{ host: window.location.hostname, port: window.location.port || (https ? 443 : 80), protocol: window.location.protocol.replace(':',''), path: '/_search' }`, `apiKey: 'proxy'` (ignored by the route). Guard `typeof window` so SSR of `nav.tsx` does not touch `window` (build the adapter lazily inside the component or in a `useMemo`).

Middleware: in both host branches, after `ensureSiteAccess` and before raw files, `if (pathname === '/_search/multi_search') return rewrite('/api/search/<user>/<project>/multi_search'...)`. Simpler: make the route `app/api/search/[user]/[project]/[[...rest]]/route.ts` so any `/_search/*` path maps to it, and rewrite `/_search/<rest>` → `/api/search/<sitePath>/<rest>`.

Contract: `searchSite` operation, tag `Site Access`, `security: [{ siteAccessCookie: [] }, {}]` if that scheme exists in `openapi.ts`, else `[]` with a description that access is by the visitor cookie or site session; request `SearchProxyBodySchema = z.object({ searches: z.array(z.object({ q: z.string(), page: z.number().optional(), per_page: z.number().optional() }).passthrough()).min(1) })`; response `z.unknown()` described as the Typesense multi_search response.

Remove `NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY` from `env.mjs`, `.env.example` and any test env; add `TYPESENSE_SEARCH_API_KEY` (optional) to both with the comment `# search-only key (documents:search on all collections); falls back to the admin key with a warning`.

- [ ] **Step 4: Build the contract, run tests, typecheck, try it**

Run: `pnpm turbo build --filter=@flowershow/api-contract && cd apps/flowershow && pnpm vitest run --project=unit "app/api/search" lib/search-proxy.test.ts && pnpm exec tsc --noEmit`
Expected: PASS. Then with the dev stack up (`pnpm dev:all` includes the `search` profile), open the e2e premium site's search box and confirm hits render with highlights; open DevTools and confirm the request goes to `/_search/multi_search` on the site host.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(search): same-origin /_search proxy behind the site gate; drop the public Typesense key"
```

---

### Task 5: Images behind the gate; restricted files stream from R2

**Files:**
- Modify: `apps/flowershow/middleware.ts:254-261, 316-323` (delete the pre-gate image rewrites; update the comments), `apps/flowershow/app/api/raw/[username]/[projectName]/[[...path]]/route.tsx`, `apps/flowershow/lib/content-store.ts`, `apps/flowershow/components/public/site-context.tsx`, `apps/flowershow/app/(public)/site/[user]/[project]/layout.tsx:346-354`
- Create: `apps/flowershow/components/public/site-image.tsx`, `apps/flowershow/lib/raw-response-headers.ts` (+ test)
- Modify (swap `import Image from 'next/image'` for `import Image from '@/components/public/site-image'`): `components/public/hero.tsx`, `nav.tsx`, `built-with-floating-button.tsx`, `mdx/list.tsx`, `mdx/obsidian-base-cards.tsx`, `mdx/listing-image.tsx`, `mdx/zoomable-image.tsx` (the `optimized: true` branch), `layouts/blog.tsx`, `layouts/post.tsx`
- Test: `apps/flowershow/lib/raw-response-headers.test.ts`, `apps/flowershow/e2e/specs/password-protection.spec.ts`, `apps/flowershow/e2e/specs/password-protection-custom-domain.spec.ts`
- Docs: `docs/adr/0008-password-protection-scope-and-enforcement.md` (amend: images are gated; restricted files stream; presigned only over 20 MB)

**Interfaces:**
- Produces:
  ```ts
  // lib/content-store.ts
  export const RAW_STREAM_MAX_BYTES = 20 * 1024 * 1024;
  export const fetchFileStream = async (key: string): Promise<{ body: ReadableStream<Uint8Array>; contentType: string | null; contentLength: number | null; etag: string | null } | null>; // null on NoSuchKey
  // lib/raw-response-headers.ts
  export function restrictedFileHeaders(contentType: string | null): Record<string, string>; // private max-age=300, nosniff, sandbox CSP unless application/pdf
  // components/public/site-context.tsx: SiteCtx gains `unoptimizedImages: boolean`
  // components/public/site-image.tsx: default export = next/image with `unoptimized` forced when useSite()?.unoptimizedImages
  ```

- [ ] **Step 1: Write the failing tests**

```ts
// lib/raw-response-headers.test.ts
it('private, nosniff and sandboxed for non-PDF', () => {
  expect(restrictedFileHeaders('image/svg+xml')).toEqual({
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'",
  });
});
it('no sandbox CSP for PDFs', () => {
  expect(restrictedFileHeaders('application/pdf')).not.toHaveProperty('Content-Security-Policy');
});
```

```ts
// e2e password-protection.spec.ts: replace 'images are accessible without auth' with
test('restricted image behind the gate: anonymous redirected', async ({ page }) => {
  const res = await page.request.get('/assets/image.jpg', { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()['location']).toContain('/_login');
});
test('direct API image call returns 401 without the cookie', async ({ page, baseURL }) => {
  const res = await page.request.get(`${baseURL}/api/raw/${TEST_USER.username}/${PASSWORD_SITE.projectName}/assets/image.jpg`);
  expect(res.status()).toBe(401);
});
// in 'authenticated':
test('restricted image behind the gate: cookie streams privately', async ({ page }) => {
  const res = await page.request.get('/assets/image.jpg');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('image/jpeg');
  expect(res.headers()['cache-control']).toBe('private, max-age=300');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
});
test('page images render unoptimized', async ({ page }) => {
  await page.goto('/basic-syntax');   // or whichever fixture page embeds assets/image.jpg
  const src = await page.locator('article img').first().getAttribute('src');
  expect(src).not.toContain('/_next/image');
});
```

Mirror the two anonymous tests in `password-protection-custom-domain.spec.ts`.

- [ ] **Step 2: Run the unit test to verify failure**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/raw-response-headers.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

`content-store.ts`: `fetchFileStream(key)` via `GetObjectCommand`; `Body.transformToWebStream()`; return null on `NoSuchKey`.

Raw route: compute `restricted = isRestricted(site.privacyMode)`. If restricted: run `hasSiteAccess` for **every** file (drop `&& !isImage`), including `serveDerivedAsset` (pass the request so it can check; 401 JSON on fail). Then, instead of the presigned redirect: `const obj = await fetchFileStream(r2Key)`; 404 if null; if `contentLength > RAW_STREAM_MAX_BYTES` → today's presigned redirect; else `new NextResponse(obj.body, { status: 200, headers: { 'Content-Type': obj.contentType ?? getContentType(ext), ...(obj.etag ? { ETag: obj.etag } : {}), ...restrictedFileHeaders(contentType), ...robotsHeaders } })`. HTML keeps its existing proxy branch (it already streams; add `Cache-Control: private, max-age=300` there for restricted sites). `custom.css` unchanged. Public sites unchanged.

Middleware: remove the two pre-gate `rewriteRawIfNeeded(..., IMAGE_FILE_EXTENSIONS)` blocks; images now reach the post-gate raw rewrite because `KNOWN_FILE_EXTENSIONS` includes them (verify `CONTENT_TYPE_EXTENSIONS` has png/jpg/jpeg/gif/svg/webp; if not, add them). Delete `IMAGE_FILE_EXTENSIONS` if unused. Update the `/_og` comment.

`site-image.tsx` (`'use client'`): `export default function SiteImage(props: ImageProps) { const site = useSite(); return <Image {...props} unoptimized={props.unoptimized || !!site?.unoptimizedImages} />; }`. Swap the imports listed above. `layout.tsx` SiteProvider: `unoptimizedImages: isRestricted(site.privacyMode)`. (`site-access/page.tsx` no longer imports Image after Task 2.)

ADR 0008: add a dated "Amended 2026-12" section: images are gated like every file; restricted files stream through `/api/raw` with private caching; presigned URLs remain only for files over 20 MB; restricted sites render images unoptimized. Reason: the exemption let anyone fetch a protected site's images, and "only invited people" (PR 2) cannot tolerate it.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/raw-response-headers.test.ts && pnpm exec tsc --noEmit && pnpm lint`
Expected: PASS. e2e in Task 11.

- [ ] **Step 5: Commit**

```bash
git commit -am "fix(raw): images behind the password gate; restricted files stream with private caching; unoptimized images on restricted sites"
```

---

### Task 6: `apps/r2-gate-worker`

**Files:**
- Create: `apps/r2-gate-worker/package.json`, `wrangler.toml`, `vitest.config.js`, `src/worker.js`, `src/gate.js`, `test/unit/gate.test.js`, `test/unit/worker.test.js`, `README.md`
- Modify: `turbo.json` (nothing if `test`/`lint` scripts exist; the workspace glob `apps/*` already includes it), `biome.json` if the root config needs the new path (check how `apps/cloudflare-worker` is linted)

**Interfaces:**
- Produces (`src/gate.js`, pure, tested without bindings):
  ```js
  /** `{ siteId, gated }` from a request pathname, or null when the path is not an object key. gated = second segment is 'main'. Decodes once; rejects bad percent-encoding, empty segments and '..'. */
  export function parseObjectPath(pathname) -> { key: string, siteId: string, gated: boolean } | null
  /** Headers for an R2 object response: object httpMetadata (content type etc), ETag, Accept-Ranges, nosniff, sandbox CSP unless application/pdf, Cache-Control immutable when `versioned` else public max-age=3600. */
  export function responseHeaders(object, { versioned }) -> Headers
  export const SANDBOX_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'";
  ```
  Worker (`src/worker.js`, `export default { fetch }`): GET/HEAD only (405 otherwise). `parseObjectPath` null → 404. If `gated` and `await env.RESTRICTED_SITES.get(siteId) !== null` → 404 `text/plain` `Not found`, `Cache-Control: no-store`. KV throws → 503. Public GET without `Range`: `caches.default.match(request)` first; miss → `env.BUCKET.get(key, { onlyIf: request.headers, range: request.headers })`; null → 404; preconditions failed (`object.body` undefined with `onlyIf`) → 304 with headers; else 200 (206 with `Content-Range` for a range) and `ctx.waitUntil(cache.put(request, response.clone()))` for full 200s. `versioned = url.searchParams.has('v')`.
- Bindings (`wrangler.toml`): `name = "flowershow-r2-gate"`, `main = "src/worker.js"`, `compatibility_date = "2024-03-18"`, `account_id = "83025b28472d6aa2bf5ae59f3724aa78"`; `[env.production]` `routes = [{ pattern = "r2.flowershow.app/*", zone_name = "flowershow.app" }]`, `[[env.production.r2_buckets]] binding = "BUCKET", bucket_name = "flowershow-cloud"`, `[[env.production.kv_namespaces]] binding = "RESTRICTED_SITES", id = "REPLACE_AFTER_wrangler_kv_namespace_create"`. Top level (used by tests) declares the same two bindings without ids.

- [ ] **Step 1: Write the failing tests**

```js
// test/unit/gate.test.js
describe('parseObjectPath', () => {
  it('splits a raw key', () => expect(parseObjectPath('/site1/main/raw/a/b.md')).toEqual({ key: 'site1/main/raw/a/b.md', siteId: 'site1', gated: true }));
  it('assets are not gated', () => expect(parseObjectPath('/site1/assets/logo.png').gated).toBe(false));
  it('restricted site: encoded id and double slash are still blocked', () => {
    expect(parseObjectPath('/%73ite1/main/raw/x.md')).toEqual({ key: 'site1/main/raw/x.md', siteId: 'site1', gated: true });
    expect(parseObjectPath('//site1/main/raw/x.md')).toBeNull();
    expect(parseObjectPath('/site1//main/raw/x.md')).toBeNull();
    expect(parseObjectPath('/site1/main/../x')).toBeNull();
    expect(parseObjectPath('/%E0%A4%A')).toBeNull();
  });
  it('root and single segment are not keys', () => { expect(parseObjectPath('/')).toBeNull(); expect(parseObjectPath('/site1')).toBeNull(); });
});
describe('responseHeaders', () => {
  it('sandboxes everything but PDFs and marks versioned objects immutable', ...);
});
```

```js
// test/unit/worker.test.js  (import { env, SELF } from 'cloudflare:test'; seed env.BUCKET.put(...) and env.RESTRICTED_SITES.put('priv', '1'))
it('serves a public object with nosniff, sandbox and etag', ...)
it('404s main/ objects of a restricted site, even when the object exists', ...)
it('serves assets/ of a restricted site', ...)
it('returns 304 on a matching If-None-Match', ...)
it('returns 206 for a Range request', ...)
it('405 for POST', ...)
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/r2-gate-worker && pnpm install && pnpm test`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** `src/gate.js`, `src/worker.js`, config files. `package.json` scripts: `test` (`vitest run`), `lint` (`biome lint .`), `deploy:production` (`wrangler deploy --env production`), `dev` (`wrangler dev --local`). Dev dependencies as `apps/cloudflare-worker` (`@cloudflare/vitest-plugin`, `@cloudflare/workers-types`, `vitest: catalog:`, `wrangler`).

- [ ] **Step 4: Run tests and lint**

Run: `cd apps/r2-gate-worker && pnpm test && pnpm lint`
Expected: PASS.

- [ ] **Step 5: Write `README.md`**: what it does, why (link ADR 0018 from Task 10), one-time setup for Rufus or Ola (`wrangler kv namespace create RESTRICTED_SITES --env production`, paste the id into `wrangler.toml` and into `RESTRICTED_SITES_KV_NAMESPACE_ID` in `apps/flowershow/lib/restricted-sites-kv.ts`, create an API token with `Workers KV Storage: Edit` scoped to the account and set `CLOUDFLARE_API_TOKEN` in Vercel, `pnpm deploy:production`, run the reconciliation script from Task 7, switch off the bucket's `r2.dev` public URL), and the verification commands: `curl -sI https://r2.flowershow.app/<public-site-id>/main/raw/<path>` → 200 with `x-content-type-options: nosniff` and the CSP; the same for a password site's id → 404; `.../assets/<logo>` → 200.

- [ ] **Step 6: Commit**

```bash
git add apps/r2-gate-worker
git commit -m "feat(r2-gate-worker): Cloudflare Worker gating restricted sites' files on r2.flowershow.app"
```

---

### Task 7: The app writes restricted site ids to KV

**Files:**
- Create: `apps/flowershow/lib/restricted-sites-kv.ts`, `apps/flowershow/lib/restricted-sites-kv.test.ts`, `apps/flowershow/scripts/sync-restricted-sites-kv.ts`
- Modify: `apps/flowershow/env.mjs` (`CLOUDFLARE_API_TOKEN: z.string().optional()`), `.env.example`, `apps/flowershow/server/api/routers/site.ts:551-627` (`setPasswordProtection`), `apps/flowershow/server/api/routers/__tests__/site.test.ts` (or the existing test file for this router)

**Interfaces:**
- Produces:
  ```ts
  export const CLOUDFLARE_ACCOUNT_ID = '83025b28472d6aa2bf5ae59f3724aa78';
  export const RESTRICTED_SITES_KV_NAMESPACE_ID: string | null = null; // set after `wrangler kv namespace create`; see apps/r2-gate-worker/README.md
  /** Marks `siteId` restricted (PUT value "1") or public (DELETE) in the Worker's KV. In production (VERCEL_ENV === 'production') a missing token or namespace id throws; elsewhere it warns once and returns. Throws on a non-2xx (404 on DELETE counts as success). */
  export async function setSiteRestricted(siteId: string, restricted: boolean, fetchImpl?: typeof fetch): Promise<void>;
  ```
  Cloudflare API: `PUT|DELETE https://api.cloudflare.com/client/v4/accounts/{account}/storage/kv/namespaces/{ns}/values/{siteId}` with `Authorization: Bearer <token>`; `listRestrictedSiteIds()` for the script via `.../keys?cursor=`.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/restricted-sites-kv.test.ts (inject fetchImpl; stub env via vi.mock('@/env.mjs'))
it('PUTs "1" for restricted and DELETEs for public', ...)       // assert method, URL, Authorization header, body
it('treats a 404 on DELETE as success', ...)
it('throws on a 500', ...)
it('throws in production when the token is missing, warns elsewhere', ...)
```

```ts
// site router test
it('setPasswordProtection reverts the DB when the KV write fails', async () => {
  // mock setSiteRestricted to reject; enable protection on a PUBLIC Premium site
  // expect: the mutation throws INTERNAL_SERVER_ERROR, and site.update was called a second time restoring privacyMode PUBLIC, accessPasswordHash null
});
it('setPasswordProtection writes KV after the DB update, true on enable and false on disable', ...)
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/restricted-sites-kv.test.ts server/api/routers`
Expected: FAIL.

- [ ] **Step 3: Implement.** In `setPasswordProtection`: after the existing `site.update`, `try { await setSiteRestricted(input.id, enabled) } catch (e) { await ctx.db.site.update({ where: { id }, data: <previous privacyMode, accessPasswordHash, accessPasswordUpdatedAt> }); throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: "Couldn't update file protection. Please try again." }) }`. Read the previous values from the `site` row already loaded. Also call `setSiteRestricted(siteId, false)` is **not** needed on site delete (the key is harmless; the reconciliation script removes it).

Script `scripts/sync-restricted-sites-kv.ts` (run with `pnpm tsx`, env via dotenvx as in other scripts): `prisma.site.findMany({ where: { privacyMode: { not: 'PUBLIC' } }, select: { id } })` → PUT each; list KV keys → DELETE any not in that set; print counts; `--dry-run` flag prints only.

- [ ] **Step 4: Run tests and typecheck**

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(privacy): write restricted site ids to Workers KV when protection changes; reconciliation script"
```

---

### Task 8: robots, root sitemap, branding, status, og, social preview

**Files:**
- Modify: `apps/flowershow/app/api/robots/[hostname]/route.ts`, `apps/flowershow/app/sitemap.ts`, `apps/flowershow/server/api/routers/site.ts:1074-1143` (`getSiteBranding`), `apps/flowershow/app/api/og/[user]/[project]/[[...slug]]/route.tsx:62-85` and `apps/flowershow/lib/social-preview.ts` (description withheld for restricted), `apps/flowershow/app/(public)/site/[user]/[project]/[[...slug]]/page.tsx:316-325` (`socialText` for restricted: name only)
- Test: `apps/flowershow/app/api/robots/[hostname]/route.test.ts` (new or existing), `apps/flowershow/lib/social-preview.test.ts`, `apps/flowershow/server/api/routers/__tests__/site-branding.test.ts` (new), e2e `password-protection.spec.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// robots route test (mock prisma + fetchFile)
it('restricted site: Disallow even with a published robots.txt', async () => {
  // site { id, privacyMode: 'PASSWORD' }, blob robots.txt exists with "User-agent: *\nAllow: /"
  // expect body === '# <proto>://<host>\nUser-agent: *\nDisallow: /\n' and no Sitemap line
});
it('public site: published robots.txt wins, generated one otherwise', ...)
// social-preview.test.ts
it('restricted sites expose the site name and no description', ...)   // socialText({ isProtected: true, ... }).description === undefined
// site-branding test
it('getSiteBranding returns title only for a restricted site', ...)   // logo null, favicon null
// e2e (unauthenticated)
test('robots.txt disallows everything', async ({ page }) => {
  const res = await page.request.get('/robots.txt');
  expect(await res.text()).toContain('Disallow: /');
  expect(await res.text()).not.toContain('Sitemap:');
});
test('root sitemap omits the password site', async ({ page }) => {
  const res = await page.request.get(`http://${process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'my.flowershow.local:3000'}/sitemap.xml`);
  expect(await res.text()).not.toContain(PASSWORD_SITE_SUBDOMAIN);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd apps/flowershow && pnpm vitest run --project=unit "app/api/robots" lib/social-preview.test.ts server/api/routers`
Expected: FAIL.

- [ ] **Step 3: Implement.** Robots: select `privacyMode` too; if `isRestricted` return the Disallow text before looking for a published file. Sitemap: `where: { privacyMode: 'PUBLIC' }`. `getSiteBranding`: select `privacyMode`; when restricted return `{ title, logo: null, favicon: null }` (still cached; the tag set is unchanged). `socialText`: when `isProtected`, `description: undefined`. The og route already passes `blob: null` and `slug '/'` for protected; make `toCardInputs` ignore `siteConfig.description` when `isRestricted` (check `lib/social-card-render.ts` for where the description is drawn and pass `null`). Status route: Task 1 covered it.

- [ ] **Step 4: Run tests and typecheck**

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "fix(privacy): robots disallow, root sitemap, branding, social text withhold restricted sites' details"
```

---

### Task 9: Contract and README checks

**Files:**
- Modify: `packages/api-contract/README.md` if it lists route files; `apps/flowershow/README.md` (env vars section: `TYPESENSE_SEARCH_API_KEY`, `CLOUDFLARE_API_TOKEN`, removed `NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY`); `apps/flowershow/e2e/README.md` (the password project now also covers images, robots, search and the sign-in page); `apps/cloudflare-worker/README.md` (one line pointing at the sibling worker)

- [ ] **Step 1: Grep for the removed env var** `grep -rn NEXT_PUBLIC_TYPESENSE_CLIENT_API_KEY --exclude-dir=node_modules .` and remove every mention (`.env.example`, `scripts/test-env`, Vercel docs in `docs/`, `turbo.json` `globalEnv` if listed).
- [ ] **Step 2: Update the READMEs** listed above.
- [ ] **Step 3: Verify** `pnpm turbo build --filter=@flowershow/api-contract && cd apps/flowershow && pnpm exec tsc --noEmit && pnpm lint`
- [ ] **Step 4: Commit** `git commit -am "docs: env and README updates for the search proxy and bucket gate"`

---

### Task 10: ADR 0018, docs page, changelog

**Files:**
- Create: `docs/adr/0018-bucket-domain-gate-and-restricted-file-serving.md`, `content/flowershow-app/changelog/2026-12-0X-password-protection-covers-everything.md` (date = merge day)
- Modify: `content/flowershow-app/docs/reference/password-protection.md`, `CONTEXT.md` (the password-protection line if it names what is covered)

- [ ] **Step 1: ADR 0018** (Status Accepted): context (ADR 0013 made every object public on `r2.flowershow.app`; `siteId` is public; Typesense queried from the browser with an all-collections key), decision (Worker + KV push on the bucket hostname gating `<siteId>/main/*`; the app writes KV in the privacy mutation and reverts on failure; search goes through a same-origin proxy that builds the request; images gated; restricted files streamed), consequences (Worker holds the ADR 0013 headers; `assets/` stays public; a 60-second CDN window after a switch for someone who knows id and path; public sites served through the Worker with Cache API; `r2.dev` must be off).
- [ ] **Step 2: Docs page**: add a "What is protected" section (pages, files, images, search, feeds, `llms.txt`, sitemap; `robots.txt` says `Disallow: /`; the site name is visible on the sign-in page and link previews), and a "Limits" note (a site synced from a public GitHub repository is still public there; pages indexed while public stay in search engines until they recrawl). Remove nothing else.
- [ ] **Step 3: Changelog entry** titled "Password protection now covers images, search and direct file links" (`authors: olayway` per the template unless told otherwise), three bullets: images and other files need the password (and pages load them without the image optimizer), search runs through your site so results need the password, direct file links on Flowershow's storage are blocked for protected sites. No screenshot (nothing visible).
- [ ] **Step 4: Commit** `git commit -am "docs: ADR 0018, password protection scope, changelog"`

---

### Task 11: Full verification and PR

- [ ] **Step 1: Unit tests and lint for the whole repo**: `pnpm lint && pnpm test`. Expected: PASS.
- [ ] **Step 2: e2e locally**: start the stack (`pnpm dev:all`, with `/etc/hosts` entries per `apps/flowershow/e2e/README.md`), then `cd apps/flowershow && npx playwright test --project=setup && npx playwright test --project=password-protection --project=password-custom-domain --no-deps && npx playwright test --project=chromium --no-deps basic-rendering links-and-embeds`. Expected: all green, including the new tests from Tasks 2, 5 and 8 and the public-site image tests unchanged.
- [ ] **Step 3: Manual check on the dev stack**: on the premium public e2e site, search returns hits; an image URL still 302s to the bucket domain with `?v=`; on the password site, after entering the password, images show and `/robots.txt` says Disallow.
- [ ] **Step 4: Open the PR** against `main` titled "Password protection covers search, the bucket domain and images (private sites PR 0)". Body: the three leaks and fixes, the Worker rollout steps for Rufus or Ola copied from `apps/r2-gate-worker/README.md`, the order (merge app changes first; the Worker and KV go live when deployed; until then restricted sites' `main/` objects stay public on the bucket domain, as today), `Fixes` nothing on GitHub (internal bead `flowershow-dbg.19`), and the session link line.
- [ ] **Step 5: Independent review** per `docs/agents/review.md` (opus): brief it with the PR diff and the spec; log the report as a PR comment; fix what matters.
- [ ] **Step 6: `gh pr checks <n> --watch`** until green.

## Rollout handoff (for Rufus or Ola, after merge)

1. Create the Typesense search-only key (`documents:search`, all collections) and set `TYPESENSE_SEARCH_API_KEY` in Vercel; redeploy. Confirm search works on a public site, then delete the old public client key in Typesense.
2. `cd apps/r2-gate-worker && wrangler kv namespace create RESTRICTED_SITES --env production`; paste the id into `wrangler.toml` and `RESTRICTED_SITES_KV_NAMESPACE_ID`; commit.
3. Create a Cloudflare API token (Workers KV Storage: Edit, this account) and set `CLOUDFLARE_API_TOKEN` in Vercel; redeploy.
4. `pnpm --filter flowershow-r2-gate deploy:production`; then run `pnpm tsx apps/flowershow/scripts/sync-restricted-sites-kv.ts` with production env.
5. Verify with the curl commands in the Worker README on a public site, a password site and an `assets/` logo.
6. Switch off the bucket's `r2.dev` public URL if it is on.
