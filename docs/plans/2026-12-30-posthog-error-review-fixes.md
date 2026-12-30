# Fix the bugs found in the PostHog error review

Seven bugs came out of a review of 30 days of PostHog errors on 2026-12-30. Each has a bead with the evidence. Two PRs, because the worker and the app deploy separately: one for `apps/cloudflare-worker`, one for `apps/flowershow`.

## Worker PR

### Worker errors never show up in Error tracking (flowershow-l2sj)

**Problem.** `captureError` in `src/utils.js` posts a `$exception` event with our own properties and no `$exception_list`. PostHog rejects each one (`missing field $exception_list`), so no issue is created: 39,666 events since May that nobody saw.

**Change.** `captureError` keeps its signature and its plain `fetch` (no SDK: the worker dropped the Typesense SDK for the same workerd reasons). It adds, from the properties the callers already pass:

- `$exception_list`: one entry with `type` (`error_name`, else `Error`), `value` (`error_message`, else an empty string) and `mechanism: { handled: true, synthetic: false }`. No stack frames; `error_stack` stays a plain property.
- `$exception_fingerprint`: `source`, the type, and the message with the event's `siteId`, `path` and `repository`, any `/repos/<owner>/<repo>`, the branch in `/git/trees/<branch>`, numbers of four or more digits and any long id-like token masked. Without it PostHog groups by type and message, and messages such as `Typesense POST /collections/<siteId>/…` would open one issue per site.
- `$issue_name`: `<source>: <type>`, so the list doesn't read "Error, Error, Error".
- `$exception_level: 'error'`.

All other properties stay on the event.

### A page is left out of search when Typesense is slow (flowershow-bncd)

**Problem.** The Typesense client gives every request 2 seconds. On a timeout `indexInTypesense` reports to PostHog and returns `null`, so the file passes as published and the page is missing from search, or keeps its old text. 1,949 index timeouts in 30 days across 19 sites; deletes time out the same way and leave deleted pages findable.

**Likely cause.** A batch runs up to 10 messages at once and one invocation may hold six connections waiting for headers. The others queue while their 2-second timers run, so a request can time out before it is sent. The timeouts come in bursts during large syncs, which fits.

**Change.** `request()` in `src/clients.js` tries twice, with 5 seconds and then 10 seconds, and a short jittered pause between. It tries again when the failure has no HTTP status (timeout, or workerd's plain `Error: Network connection lost.`) or the status is 429 or 5xx. Each try gets its own timeout signal, and reading the body is inside the try. A 4xx other than 429 is not retried. One place covers every caller: queue consumer, file pages, PDF text, Word conversion, the cleanup cron.

**What stays as it is.** When both tries fail, the file still passes and the failure is reported to PostHog, which will now show it (flowershow-l2sj). The plan review found that an `error` row would do harm: it fails the whole publish (`fl` exits 1, the dashboard says files have errors) for a page that is live, and a GitHub site could never clear it, because a file whose sha is unchanged is not synced again. Re-indexing pages missed during a real search outage is a separate bead.

**Known limit.** A second try can land after a newer event for the same file was handled: an old version can overwrite a newer one, and a page deleted in between gets its search document back, with nothing left to remove it. The window exists today (2 seconds) and grows to about 16. Closing it is a separate bead.

### Logo and `_restricted` objects reported as errors (flowershow-grwc)

**Problem.** `handleMessage` calls `parseObjectKey` on every R2 event before its `try`. A key outside `{siteId}/{branch}/raw/` throws `Invalid key format`, which rejects the `Promise.all` in `queue()`: the error is reported and the whole batch of up to 10 messages is retried.

**Change.** `parseObjectKey` returns `null` instead of throwing, and its pattern lets the path contain a newline. In `handleMessage`, a key that has no `{siteId}/{branch}/raw/` prefix is acknowledged without a report, like derived keys and non-`main` branches. A key with that prefix that still doesn't parse (an empty path) is reported and acknowledged, so it no longer fails the batch.

## App PR

### GitHub App suspend webhook fails (flowershow-equx)

**Problem.** GitHub sends `installation.suspended_by` as a user object. The webhook and the install callback type it as `string | null` and write it to `GitHubInstallation.suspendedBy` (`String?`), so Prisma throws: the suspension is not saved and the token cache is not cleared.

**Change.** Type it as `{ login: string } | null` and store the login, in the three writes in `app/api/webhooks/github-app/route.ts` and the one in `app/api/github-app/callback/route.ts`. No migration. The webhook contract gains the field. Tests use GitHub's real object.

**Not in this PR.** Suspensions that failed to save stay wrong in the database, and those installations count as active. Correcting the rows is a change to production data: a separate bead.

### Magic-link sign-in fails when Resend rejects the address (flowershow-eohj)

**Problem.** Resend answers 422 `Invalid to field` for some addresses that pass `normalizeEmail`. We retry, report an exception, and show "try again in a moment", which can't help. The event doesn't carry the address, so the shape is unknown. It could not be reproduced: the Resend key in the local `.env.prod` is no longer valid.

**Change.**

- `normalizeEmail` also refuses what can never be a deliverable address: control and invisible characters, a domain label that is empty, starts or ends with a hyphen or holds anything but letters, digits and hyphens, a last label shorter than two characters or all digits, and a mailbox name over 64 characters. Letters outside ASCII and odd dots in the mailbox name (`a..b@docomo.ne.jp`) stay allowed. The first build refused those too, on the guess that Resend does; the code review pointed out that an existing account with such an address would be locked out if the guess is wrong, and we could not check either way. Tightening further waits for the shapes the next point records.
- A Resend 422 whose message names the `to` field is not retried and not reported as an exception. It is recorded as a plain PostHog event with the address reduced to its shape (ASCII letters to `a`, digits to `9`, other letters to `u`, invisible and control characters to `?`), so the next one tells us what still gets through. Other 422s (our own bad request) are reported as before.
- On that path the verification token NextAuth just saved is deleted, before anything is sent to PostHog. Otherwise a second try within the minute meets the cooldown, sends nothing and shows "Check your inbox".
- The sign-in error message for `EmailSignin` also tells the visitor to check the address.

### `/api/raw` returns 500 for a NUL byte in the path (flowershow-dmom)

**Problem.** `%00` in a URL reaches Prisma and Postgres answers `22021`. Seen on `/api/raw` and on the tag pages in the same scan.

**Change.** One guard at the top of `middleware.ts`: a request whose path or query string contains a literal `%00` gets a 400 before any routing. The middleware matches `/api/*` and site pages, so both are covered and the raw route is not touched (PR #1644 edits it). Not covered, and logged as a separate bead: `%2500` on the two routes that decode twice (`/api/og`, `/api/search`), and NUL written as `\u0000` inside JSON (tRPC input in a query string or a body).

### Site login returns 500 for a body that is not a form (flowershow-b72b)

**Problem.** `request.formData()` throws on a JSON or empty body.

**Change.** Catch it and answer 400 `{ error: 'Invalid form data' }`; the contract's 400 description says so.

## Overlaps with open PRs

- #1644 (PR previews) edits the GitHub webhook route and `routes/webhooks.ts`; ours changes a few lines in each. Merge ours first, #1644 rebases.
- #1624 (Resend newsletter) edits `server/auth.ts`.
