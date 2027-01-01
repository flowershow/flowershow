# Cloudflare Worker — Flowershow Publish Pipeline

A Cloudflare Worker that drives the Flowershow publish pipeline. It combines:

- **`GitHubSyncWorkflow`** — orchestrates GitHub-triggered publishes: fetches the GitHub tree, diffs against stored `Blob` records, creates `Publish`/`PublishFile` records, and uploads files to R2.
- **`DocConversionWorkflow`** — converts one uploaded Word document (`.docx`) to a page, or (`kind: 'pdf-text'`) extracts a PDF page's text for search. See [Word documents](#word-documents-docx) and [PDF file pages](#pdf-file-pages-pdf).
- **`PublishFinalizerWorkflow`** — shared by all publish paths. Polls until all `PublishFile` rows reach a terminal state, then sets `Publish.completedAt` and revalidates Next.js cache tags.
- A **Queue consumer** that fires on every R2 event: on **PUT**, parses frontmatter, extracts image dimensions, upserts `Blob` records, and indexes in Typesense (a `draft: true` page is stored but not indexed, and loses any earlier search document; after each search write the consumer reads the `Blob` again, and drops the document if the page is gone or lost its address meanwhile, or indexes the stored version again if the page was replaced; the Word and PDF workflows do the same); on **DELETE**, removes the `Blob` record and Typesense document. Only `.md`/`.mdx` files are processed as pages (`.docx` files are handed to `DocConversionWorkflow`; `.pdf` files become [file pages](#pdf-file-pages-pdf)); everything else, including `.html` files such as the reserved root `_footer.html` and `_navbar.html` (custom footer and navbar), is stored as a plain, non-page `Blob` (no `app_path`, metadata, links, tags or search index). See `SITE_CHROME_FILES` in `@flowershow/core`.
- **HTTP endpoints** for triggering workflows and a dev-mode adapter for MinIO webhook events.
- A **daily cron** that purges deleted sites from storage, database, and Typesense.

The sibling worker [`apps/r2-gate-worker`](../r2-gate-worker/README.md) fronts the bucket's public hostname (`r2.flowershow.app`) and hides the files of password-protected sites; this worker only writes to the bucket.

## Architecture

### How a publish works

Two publish paths share one Queue consumer and one `PublishFinalizerWorkflow`.

**GitHub path** (`POST /sync`):

1. Terminates any in-flight `GitHubSyncWorkflow` for the site, then starts a new one.
2. Workflow creates the `Publish` record, diffs the GitHub tree against stored `Blob` records, creates `PublishFile` rows, and starts `PublishFinalizerWorkflow` with the sync's instance id.
3. Workflow uploads files to R2 with `publishId` in object metadata. Deleted files are removed from R2 immediately with terminal `PublishFile` rows; Blob/Typesense cleanup follows via `DeleteObject` → queue consumer.
4. Each R2 PUT fires a queue event. The consumer reads the file, computes a git-compatible SHA-1, upserts the `Blob`, indexes in Typesense, and flips the `PublishFile` row to `success` (or `error`). If processing fails (database or storage unreachable, say), the message is retried after 5, 30 and 120 seconds and the row stays `uploading`; it becomes `error` after the last try, or at once when a retry cannot help (too large, or data Postgres rejects). Failed deletes are retried the same way. If the database is still down after the last try, the finalizer expires the row after an hour. A Typesense failure never fails the file, since the page is already live, but it is always reported to PostHog (`source: worker_typesense_index` / `worker_typesense_delete`). A Typesense request that times out, loses its connection or gets a 429 or 5xx is tried twice (with a timeout of 5 s, then 10 s) before it counts as failed. If Typesense rejects the document itself (HTTP 400, e.g. `authors` is not a list), the row is set to `error` with `Not added to search: <reason>` so the author sees it.
5. `PublishFinalizerWorkflow` polls every 10 s until no `uploading` rows remain, then sets `Publish.completedAt` and revalidates Next.js cache tags. While the GitHub sync is still running it polls once a minute, and those polls do not count towards its one-hour timeout.

**Pull request previews** (`POST /sync` with `previewPublishId`): a preview is a temporary `Site` row (`preview_pr_number` is set) and its builds are GitHub syncs of its own site id (`src/pr-preview.js`, `docs/plans/2026-12-26-branch-previews.md`). They differ from a live sync in this way:

- `/sync` and the workflow refuse a request whose kind does not match the site, so a preview build cannot touch a live site.
- The app picks the publish id and stores it in `Site.preview_publish_id`. Before every upload batch the workflow checks that it is still there and the preview has not expired, and stops if not.
- Files the live site already has are copied from it in R2 (after checking their sha) instead of being fetched from GitHub.
- A preview over 5,000 files or 1 GB, or whose `config.json` is not valid, fails.
- The result is sent to the app (`POST /api/internal/previews`), which writes the pull request comment. The daily cron calls the same route first, to end previews whose pull request has closed.

**Presigned path** (`POST /start-finalizer`) — CLI, Obsidian, dashboard:

1. The Next.js app creates `Publish` + `PublishFile` records and presigned R2 PUT URLs, then calls `/start-finalizer` to start `PublishFinalizerWorkflow`.
2. Clients upload files directly to R2 → Queue consumer processes each file → `PublishFinalizerWorkflow` polls and finalizes as above.

**Anonymous path** (no `publishId`): same as presigned but no `Publish` or `PublishFile` records exist; the consumer processes files without attempting lifecycle finalization.

### R2 object key format

```
{siteId}/{branch}/raw/{path}
```

Example: `my-site/main/raw/blog/welcome.md`

Converted Word documents also write **derived objects** (not Blobs) beside the raw files:

```
{siteId}/main/derived/{path}/{sha}/index.md        converted Markdown
{siteId}/main/derived/{path}/{sha}/image{N}.{ext}  extracted images (png, jpg, gif, webp)
```

`sha` is the git-compatible SHA-1 of the `.docx` bytes. The queue consumer acks any `{siteId}/main/derived/` key without processing it. The app serves the images at `/_derived/{path}/{sha}/image{N}.{ext}`.

### Word documents (`.docx`)

A `.docx` is published as a page at its slug (`My Notes/Q3 Report.docx` → `/My+Notes/Q3+Report`) and still downloads from its own path.

1. On a PUT, the queue consumer streams the file to compute its sha and starts a `DocConversionWorkflow` with id `sha1("{siteId}:{path}:{sha}:{publishId}")` and params `{ siteId, path, sha, size, publishId }`. A duplicate id (a redelivered message) counts as done; publishing the same bytes again starts a new instance, which settles its own `PublishFile`. The consumer does not touch the `Blob` or `PublishFile`, except when the workflow cannot be started: then the message is retried, and after the last try the `PublishFile` is set to `error` (`Could not start converting this Word document.`).
2. Step `convert` (`src/converted-document.js`): reads the file (stopping if it was deleted or replaced by a newer version), converts it with mammoth + unified (`src/docx/`), and writes the images, then `index.md`, under `derived/{path}/{sha}/`.
3. Step `index`: runs the Markdown pipeline on `index.md` for the `.docx` Blob (`app_path` from the slug, `sha`/`size` of the Word file, `metadata.convertedWith = 'mammoth-1'`), sets the `PublishFile` to `success`, purges the site's cache (always, not only at the end of a publish), and only then deletes older `{sha}` folders (the app caches page content for 60 s). Conversion warnings (dropped equations or images, a document search rejected) do not fail the file: they go to PostHog (`source: worker_docx_convert`) and the logs. If a `.md`/`.mdx` has the same URL, it wins: the Word file is stored as a plain download (no `app_path`, metadata, links, tags or search document) and its derived folders are removed. If the file was deleted or replaced while converting, the workflow stops and sets this upload's pending `PublishFile` to `canceled`.
4. A failed conversion (too large, not a valid `.docx`, zip limits, or retries used up) never fails the publish: the `PublishFile` is set to `success` and the failure is reported to PostHog (`source: worker_docx_convert`). A previously converted version stays live; otherwise the file is stored (or updated, with the new `sha`/`size`) as a plain download. Rule: a Word file must never fail a publish that would have succeeded before conversion existed. Each step retries twice (5 s, exponential backoff), except for documents that cannot be converted.
5. Deleting the `.docx` removes its Blob and the whole `derived/{path}/` folder.

Conversion limits: the `.docx` must be at most 10 MB; its zip may hold at most 500 entries and 200 images, with `word/document.xml` at most 20 MB and 60 MB uncompressed in total. Only PNG, JPEG, GIF and WebP images are kept; equations are dropped (reported to PostHog, not to the author); links other than http(s), mailto, fragments and relative ones are removed.

Deploy order: the app first, then the worker (a worker that converts before the app can render converted pages makes the old app serve raw `.docx` bytes as pages). Roll back in reverse: the worker first, then the app. See the rollout section of `docs/plans/2026-11-18-docx-conversion-design.md`.

### PDF file pages (`.pdf`)

A `.pdf` is a file page: the file is the page and the app shows it in a viewer; nothing is converted or derived (ADR 0018, `docs/plans/2026-12-05-file-pages-design.md`). `src/file-page.js` and `src/pdf-text.js`.

1. On a PUT, the queue consumer hashes the file and stores its Blob with `app_path` from the slug (`report.pdf` → `/report`, never a folder index) and `metadata.title` from the file name (`Q3_report-final` → "Q3 report final"), then sets the `PublishFile` to `success`. When the sha changed it deletes the old search document.
2. One page per address, by `pageRank` in `@flowershow/core` (md/mdx/canvas > docx > pdf > csv > tsv): a PDF with a higher-ranked Blob at its address is stored as a plain download (checked before and after the write, so parallel publishes end with one page), and a PDF that takes an address clears `app_path`, metadata and the search document of any lower-ranked Blob there.
3. It then starts a `DocConversionWorkflow` (`kind: 'pdf-text'`, id `sha1("{siteId}:{path}:{sha}:{publishId}")`, plus the attempt number on a retry). The workflow reads the PDF (skipped above 25 MB), extracts its text and own title with unpdf, merges `metadata.title` (the PDF's title if sensible, else the file-name title) and `metadata.description` (first ~200 characters) with an UPDATE guarded by `sha` and `app_path IS NOT NULL`, and only if a row matched writes the Typesense document (text capped at 100 KB) and purges the site cache. A replaced, deleted or demoted file matches no row and the workflow stops. Failures go to PostHog (`source: worker_pdf_text`) and never fail the publish; a scanned PDF is indexed by title only.

Deploy order: the app first, then the worker. Rollback SQL: see the design's rollout section.

### HTTP endpoints

| Method | Path               | Auth                         | Description                                      |
| ------ | ------------------ | ---------------------------- | ------------------------------------------------ |
| `POST` | `/sync`            | Bearer `SYNC_TRIGGER_SECRET` | Start a GitHub-sync Workflow for a site          |
| `POST` | `/start-finalizer` | Bearer `SYNC_TRIGGER_SECRET` | Start a presigned-path Workflow instance         |
| `POST` | `/queue`           | None (dev only)              | Receive MinIO S3 webhook events and enqueue them |
| `GET`  | `/health`          | None                         | Health check                                     |

## Local Development

The simplest approach is to run everything from the repo root with `pnpm dev:up`, which starts Postgres, MinIO (with the bucket and webhook pre-configured), the Next.js app, and this worker all at once.

### Option A — run everything together (recommended)

```bash
# From the repo root:
pnpm dev:up
```

This starts:

- **Postgres** on port 5432 (`flowershow-dev` database)
- **MinIO** on port 9000 (console at port 9001) — bucket `flowershow` created, webhook to `localhost:8787/queue` wired up automatically
- The **Next.js app** and this **worker**

To include Typesense (full-text search):

```bash
pnpm dev:up --search
```

### Option B — run only the worker

Use this when you want to work on the worker in isolation.

1. Start infrastructure:

   ```bash
   # From the repo root:
   docker compose up -d postgres minio
   ```

2. Create your local environment file:

   ```bash
   cd apps/cloudflare-worker
   cp .dev.vars.example .dev.vars
   # Edit .dev.vars as needed
   ```

3. Start the worker:

   ```bash
   npm run dev
   ```

   The worker runs at `http://localhost:8787`.

### Environment variables

`.dev.vars` is only used in local development (`npm run dev`). In production and staging, all vars are set via the Cloudflare dashboard.

| Variable                 | Required | Description                                                            |
| ------------------------ | -------- | ---------------------------------------------------------------------- |
| `DATABASE_URL`           | Yes      | PostgreSQL connection string                                           |
| `GITHUB_APP_ID`          | Yes      | GitHub App ID (for installation token generation)                      |
| `GITHUB_APP_PRIVATE_KEY` | Yes      | Base64-encoded PEM: `base64 -i private-key.pem \| tr -d '\n'`          |
| `SYNC_TRIGGER_SECRET`    | Yes      | Shared secret — must match `CF_WORKER_SECRET` in Next.js `.env`        |
| `INTERNAL_API_SECRET`    | No       | Secret for post-publish revalidation callbacks to Next.js              |
| `NEXTJS_APP_URL`         | No       | Next.js base URL (e.g. `http://localhost:3000`) for cache revalidation |
| `S3_ENDPOINT`            | Dev      | MinIO URL (default: `http://localhost:9000`)                           |
| `S3_ACCESS_KEY_ID`       | Dev      | MinIO access key (default: `minioadmin`)                               |
| `S3_SECRET_ACCESS_KEY`   | Dev      | MinIO secret (default: `minioadmin`)                                   |
| `S3_BUCKET`              | Dev      | MinIO bucket name (default: `flowershow`)                              |
| `S3_FORCE_PATH_STYLE`    | Dev      | Set to `true` for MinIO                                                |
| `TYPESENSE_HOST`         | No       | Typesense host                                                         |
| `TYPESENSE_PORT`         | No       | Typesense port                                                         |
| `TYPESENSE_PROTOCOL`     | No       | Typesense protocol                                                     |
| `TYPESENSE_API_KEY`      | No       | Typesense API key (write access to all collections)                    |
| `POSTHOG_KEY`            | No       | PostHog project API key for error tracking                             |

### Manual file upload (smoke test)

With the worker and MinIO running, upload a file and watch it process end-to-end:

```bash
mc cp myfile.md local/flowershow/{siteId}/main/raw/myfile.md
```

MinIO fires a webhook to the worker's `/queue` endpoint, which enqueues the event. The queue consumer processes the file and writes a `Blob` record to the database. Watch the worker terminal for logs.

> **MinIO client setup:** If you haven't installed and configured `mc` yet:
>
> ```bash
> brew install minio/stable/mc             # macOS; see https://min.io/docs/minio/linux/reference/minio-mc.html for Linux
> mc alias set local http://localhost:9000 minioadmin minioadmin
> ```

> **Alias matters:** always use `local/flowershow/...` (the configured alias), not `minio/flowershow/...`.

## Running Tests

### Unit tests

No external services required. Tests run inside workerd (the Workers runtime) via [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), using the compatibility date and flags at the top of `wrangler.flowershow.toml`, so code or dependencies that work in Node but break in Workers fail here rather than in production. Outbound `fetch` is mocked with [`@msw/cloudflare`](https://developers.cloudflare.com/workers/testing/vitest-integration/mock-outbound-requests/).

```bash
npm test
```

Runs `test/unit/*.test.js` via Vitest.

### E2E tests

Spins up the actual worker via Wrangler's `unstable_dev()` API and exercises the full queue consumer → database pipeline against live Postgres and MinIO instances.

**Prerequisites:** Postgres and MinIO must be running:

```bash
# From the repo root:
docker compose up -d postgres minio
```

**Run:**

```bash
npm run test:e2e
```

Each test creates a unique `siteId`-scoped dataset and cleans up after itself, so tests are safe to run against the shared dev database.

| Suite                            | What it verifies                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------- |
| A — presigned happy path         | Markdown processed → `Blob` created with `sha`/`size`/`metadata`; `Publish.completedAt` set        |
| B — `publish: false` frontmatter | File suppressed; `PublishFile` flipped to `success`; no `Blob` created                             |
| C — image file                   | PNG dimensions extracted; `Blob` created with `width`/`height`                                     |
| D — multi-file publish           | 3 files processed concurrently; atomic completion fires exactly once                               |
| F — anonymous upload             | No `publishId` in metadata → `Blob` created; no `Publish` touched                                  |
| G — delete event                 | `DeleteObject` queue event → `Blob` removed from database                                          |

## Deployment

### Prerequisites

Create the Cloudflare queues and workflows before the first deploy (one-time, per environment):

```bash
npx wrangler queues create flowershow-markdown-queue           # production
npx wrangler queues create flowershow-markdown-queue-staging   # staging
```

Workflows are registered automatically by Wrangler on first deploy.

### Deploy

```bash
pnpm deploy:staging     # staging environment
pnpm deploy:production  # production environment
```

Both deploy scripts first rebuild `@flowershow/core` (`pnpm run build:core`) and only then run `wrangler deploy`. Wrangler bundles the worker's `@flowershow/core` dependency from the deployer's local `packages/core/dist`, which is gitignored, so a stale build would silently ship old logic. This is a prefix inside the script rather than a `predeploy:*` hook because pnpm does not run `pre*` scripts by default. Run `pnpm install` at the repo root first so the workspace is linked. If you ever call `wrangler deploy` directly, run `pnpm --filter @flowershow/core build` immediately before it.

The production account ID is pinned in `wrangler.flowershow.toml`. If you keep several wrangler logins (profiles), make sure the one in use can see the Datopian account. Older wrangler versions ignore profiles and read the default login. If a deploy says the account isn't accessible, run `npx wrangler@latest whoami` to check which login is active.

Both commands pass `--keep-vars` so secrets set via the dashboard are not overwritten.

### Required secrets (set in Cloudflare dashboard → Worker settings → Variables)

| Variable                 | Description                        |
| ------------------------ | ---------------------------------- |
| `DATABASE_URL`           | PostgreSQL connection string       |
| `GITHUB_APP_ID`          | GitHub App ID                      |
| `GITHUB_APP_PRIVATE_KEY` | Base64-encoded PEM private key     |
| `SYNC_TRIGGER_SECRET`    | Shared secret with the Next.js app |
| `INTERNAL_API_SECRET`    | Revalidation callback secret       |
| `NEXTJS_APP_URL`         | Next.js base URL                   |
| `TYPESENSE_HOST`         | Typesense host                     |
| `TYPESENSE_PORT`         | Typesense port                     |
| `TYPESENSE_PROTOCOL`     | Typesense protocol                 |
| `TYPESENSE_API_KEY`      | Typesense API key (write access)   |

R2 bucket bindings and workflow bindings are declared in `wrangler.flowershow.toml` and applied automatically on deploy.

### Queues and workflows per environment

| Environment | Queue                               | Workflow                              |
| ----------- | ----------------------------------- | ------------------------------------- |
| Production  | `flowershow-markdown-queue`         | `flowershow-publish-workflow`         |
| Staging     | `flowershow-markdown-queue-staging` | `flowershow-publish-workflow-staging` |
| Dev         | `markdown-processing-queue-dev`     | `flowershow-publish-workflow-dev`     |

## Project Structure

```
src/
  worker.js                    — HTTP endpoints (/sync, /start-finalizer, /queue dev adapter, /health),
                                 queue consumer entry, cron handler
  github-sync-workflow.js      — Cloudflare Workflow: GitHub tree fetch, diff, upload to R2
  publish-finalizer-workflow.js — Cloudflare Workflow: polls PublishFile rows, sets Publish.completedAt,
                                  revalidates Next.js cache tags
  queue-consumer.js            — Queue consumer: file processing, Blob upsert, Typesense indexing
  clients.js                   — Factory functions for Postgres, S3/R2, and Typesense clients; env validation
  github.js                    — GitHub App JWT generation, installation token fetch, tree and file APIs
  utils.js                     — ID generation, PostHog error capture, shared helpers
  pr-preview.js                — Pull request previews: guards, limits, reuse of live files
  report-to-app.js             — Sends preview results to the Next.js app
  storage.js                   — R2/S3 file upload, delete, site cleanup

test/
  unit/
    github-sync-workflow.test.js — Unit tests for the GitHub sync workflow
    pr-preview.test.js           — Unit tests for pull request preview builds
    queue-consumer.test.js       — Unit tests for the queue consumer
    search-indexing.test.js      — Typesense indexing through the real client and runtime fetch

wrangler.flowershow.toml — Workers config: queues, workflows, crons, R2 bindings, environments
vitest.unit.config.js    — Vitest config for unit tests (runs in workerd)
vitest.e2e.config.js     — Vitest config for E2E tests (single-fork, 30s timeout per test)
.dev.vars.example        — Template for local environment variables
```

## Metadata Extraction

The queue consumer extracts the following from markdown files:

### Title

1. `title` field in frontmatter
2. First H1 heading in the content body
3. Filename without extension as fallback

### Description

1. `description` field in frontmatter
2. If it is missing (absent, `null`, or an empty/whitespace-only string), a computed description: the opening sentence of the first prose paragraph as plain text, at most 140 characters, from `extractDescription` in `@flowershow/core` (headings, images, callouts, lists, code, tag-only lines, Dataview inline fields and similar non-prose openings are skipped; a very short opener is extended with the next sentences while they fit). If the body has no prose, no description is stored.

### Computed fields

`Blob.metadata.computed` lists the fields filled in at ingestion rather than written by the author: `'title'` when frontmatter has no `title`, `'description'` when a description was computed. The key is omitted when nothing was computed. A `computed` key in the page's own frontmatter is stripped, so authors can't set it. The app uses the flag, e.g. to avoid repeating a computed description above the page body.

### Other frontmatter fields

All other frontmatter key-value pairs are stored as-is in `Blob.metadata`.

To add more extraction logic, edit `parseMarkdown` in [src/queue-consumer.js](src/queue-consumer.js).

### Suppressing files

A file with `publish: false` in its frontmatter is deleted from R2, which fires a `DeleteObject` event that removes the `Blob` and Typesense document. The `PublishFile` row is flipped to `success` since the file was intentionally suppressed.

When the frontmatter isn't valid YAML, the page is published without it, but `publish` and `draft` are still read, each entry parsed on its own (`readFlags`). In a block without a closing `---`, only the `key:` lines right under the opening `---` count.

## Known Limitations and Gotchas

- **GitHub sync size**: A step output is capped at 1 MiB, so the sync plan (the batches of files to upsert and delete) is stored in R2 under `{siteId}/_github-sync/raw/{publishId}/` and deleted when the sync completes. Each batch of 20 files is one step, and an instance runs at most 10,000 steps by default, which is roughly 200k changed files. In practice the GitHub rate limit (next bullet) sets the time: about 5,000 changed files per hour, so 200k files would take about 40 hours. GitHub's tree listing stops at 100,000 entries or 7 MB: when it comes back truncated, the sync fails before it deletes anything. Files stream from GitHub into R2; files over 100 MB are marked as errors without being downloaded.
- **GitHub rate limit**: Each file is one GitHub API request, and an installation (one GitHub account or organisation, shared by all its repos) gets about 5,000 requests per hour. When GitHub refuses files for the rate limit (403 or 429 with `x-ratelimit-remaining: 0` or `retry-after`), the batch sleeps until the reset and fetches those files again; a batch waits at most 3 times, then its refused files are marked as errors. A first sync of 6,000 files therefore takes a little over an hour. The finalizer does not expire files while the sync is running. The tree and `config.json` requests are not retried this way: a sync that starts while the limit is used up fails at `plan-sync`, after the step's default retries.
- **Site config**: `plan-sync` reads `config.json` (`contentInclude`, `contentExclude`) from the same tree as the file list. For a key that `config.json` doesn't set, the Content Include / Content Exclude saved in the site settings (`Site.config_json`) applies; with neither, every file is published. If the site settings would leave out every file, the sync stops before changing any files and records that as an error in the publish history. If the request fails, the step retries and then the sync fails. If the file isn't usable (invalid JSON, or a list of the wrong type), the sync stops before changing any files and records the reason as an error on `config.json` in the publish history.
- **Workflow replays**: The runtime throws into `run()` when it resets an instance, for example on every deploy of this worker, and then runs `run()` again from the start; finished steps return their stored output. So the `catch` block of a workflow must not change state that a later step needs, and a step must tolerate running again after it already took effect (`start-publish-finalizer` accepts an existing finalizer). `GitHubSyncWorkflow` therefore leaves its sync plan in R2 when it fails; site deletion removes it.
- **File size limit**: The queue consumer reads markdown files whole and rejects ones over 10 MiB. Other files are streamed, so their size is limited only by the API's upload cap; images over 10 MiB get their dimensions from their first 10 MiB.
- **Dev Workflow workaround**: `env.PUBLISH_WORKFLOW.get()` does not resolve correctly in Miniflare (local dev). In `dev` mode, the queue consumer's completion check finalizes the `Publish` record directly rather than sending a `publish-complete` event to the Workflow.
- **At-least-once delivery**: Cloudflare Queues deliver messages at least once. The atomic completion `UPDATE` and the `Blob` upsert (`INSERT ... ON CONFLICT DO UPDATE`) are both idempotent, so redelivery is safe.
- **GitHub App private keys**: GitHub generates PKCS#1 keys; Web Crypto only accepts PKCS#8. `github.js` handles the conversion at runtime — no pre-processing of the key is needed beyond base64-encoding.
