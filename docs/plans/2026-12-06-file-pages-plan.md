# File pages (PDF, then CSV) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `report.pdf` → a page at `/report` (viewer + download), then `data.csv`/`.tsv` → a page at `/data` (sortable table + download), without converting the files.

**Architecture:** A new "file page" kind in `@flowershow/core` (the file is the Page File, no derived content). The worker gives these files an `appPath` inline and keeps one page per address (rank md/mdx/canvas > docx > pdf > csv > tsv); PDF text for search and description is extracted in the existing `DocConversionWorkflow` with unpdf. The app renders a `FilePage` header plus a viewer (react-pdf / flat-ui Grid) instead of the Markdown pipeline.

**Tech Stack:** TypeScript (core, Next.js app), JS Cloudflare Worker + Workflows, Postgres via `sql` tagged templates, Typesense, react-pdf/pdfjs-dist, unpdf, papaparse, Playwright, Go (fl CLI).

**Spec:** `docs/plans/2026-12-05-file-pages-design.md` (approved 2026-12-06). Read it first.

## Global Constraints

- Existing links and embeds must resolve exactly as today: `PAGE_FILE_EXTENSIONS` and `matchLinkTarget` are not changed.
- File pages: no folder index (`index.pdf` → `/index`), not in listings or RSS, no annotations/page actions/llms.txt.
- Collision rank: md/mdx/canvas > docx > pdf > csv > tsv. At most one Blob with a given `app_path` per site after the worker runs.
- A file page loses to a folder of the same name, `/tags`, and changelog folder URLs.
- Text extraction cap 25 MB per PDF; PDF search text cap 100 KB; CSV table reads the first 5 MB (existing `bytes = 5132288`).
- PDF/CSV handling never fails a publish: failures → `captureError` (`source: 'worker_pdf_text'`), PublishFile stays `success`.
- Workflow instance id stays `sha1(siteId:path:sha:publishId)`.
- The workflow writes metadata only via a conditional merge `UPDATE … WHERE site_id AND path AND sha AND app_path IS NOT NULL`, never `upsertBlob`.
- pdf.js worker self-hosted via `new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)`; no unpkg.
- No DB migration, no env var. Deploy app before worker.
- Commits end with `Claude-Session: https://claude.ai/code/session_01KA2bCuAV1QpxzCF7hr2SZC`. Code changes go via PR.

## Review Focus

1. `report.md` and `report.pdf` in the same publish, either arrival order → exactly one Blob with `app_path = '/report'` (the md) and the pdf has no search document. Pinned in Task 2.
2. Re-publishing the same PDF bytes → description and search text come back (not reset to title only). Pinned in Task 3.
3. A PDF replaced by a scanned PDF → the old text is gone from search. Pinned in Task 2.
4. `blog.pdf` next to a `blog/` folder, and `tags.pdf` → `/blog` and `/tags` behave as before. Pinned in Task 4.
5. A PDF on a password-protected site → the page viewer loads (same redirect path as embeds). Pinned in Task 6 (manual check on preview).

---

## PR 1: PDF pages (`flowershow-eiz.14`) and fl CLI (`flowershow-eiz.8`)

### Task 1: Core helpers

**Files:**
- Modify: `packages/core/src/convertible.ts`, `packages/core/src/index.ts`
- Test: `packages/core/src/convertible.test.ts`

**Interfaces:**
- Produces: `FILE_PAGE_EXTENSIONS: ReadonlySet<string>` (`pdf` only in PR 1; `csv`, `tsv` added in Task 9), `isFilePagePath(path): boolean`, `PAGE_EXTENSIONS: readonly string[]` (md, mdx, docx + file pages; for Prisma `in`), `pageRank(path): number` (lower wins: md/mdx/canvas 0, docx 1, pdf 2, csv 3, tsv 4; non-pages `Infinity`), and `pageSlugFromPath` returning a slug for file pages with only the extension stripped.

- [ ] **Step 1: Write failing tests** in `convertible.test.ts`:
  - `pageSlugFromPath('report.pdf') === '/report'`, `pageSlugFromPath('Docs/Q3 Report.pdf') === '/Docs/Q3+Report'` (whatever `encodeSlug` gives for the docx equivalent; assert equality with `pageSlugFromPath('Docs/Q3 Report.docx')`), `pageSlugFromPath('index.pdf') === '/index'`, `pageSlugFromPath('docs/README.pdf') === '/docs/README'`.
  - `isFilePagePath('a/B.PDF') === true`, `isFilePagePath('a.md') === false`.
  - `pageRank('a.md') < pageRank('a.docx') < pageRank('a.pdf')`; `pageRank('a.png') === Infinity`.
  - `isMarkdownLikePage('a.pdf') === false` (unchanged meaning).
- [ ] **Step 2:** `pnpm --filter @flowershow/core test` → FAIL.
- [ ] **Step 3:** Implement in `convertible.ts`; export from `index.ts`. For file pages, slug = `encodeSlug('/' + pathWithoutExt)` matching how `filePathToSlug` forms non-index slugs (do not route through the index/README rule).
- [ ] **Step 4:** Tests pass; `pnpm turbo build --filter=@flowershow/core`.
- [ ] **Step 5:** Commit `feat(core): file page helpers (pdf)`.

### Task 2: Worker: PDF becomes a page inline; one page per address

**Files:**
- Create: `apps/cloudflare-worker/src/file-page.js`
- Modify: `apps/cloudflare-worker/src/queue-consumer.js` (`handleMessage` dispatch; call `claimAddress` from `processMarkdownFile`/`indexMarkdownPage` and `indexConvertedDocument` when a page is written; `titleFromFileName` humanises file pages like docx; export `removeFromTypesense`, `indexInTypesense` if needed)
- Modify: `apps/cloudflare-worker/src/converted-document.js` (call `claimAddress` after a successful index)
- Test: `apps/cloudflare-worker/test/unit/file-page.test.js` (follow `converted-document.test.js` mocking style)

**Interfaces:**
- Consumes: `pageRank`, `isFilePagePath`, `computeAppPath`, `upsertBlob`, `updatePublishFile`, `revalidateIfPublishDone`.
- Produces:
  - `processFilePage({ storage, sql, typesense, env, siteId, path, key, publishId })`: hash the stored file; read the existing Blob's sha; if a Blob with a lower `pageRank` holds `computeAppPath(path)` → `upsertBlob(... appPath: null)` + clear search doc; else `upsertBlob` with `appPath` and `metadata = { title: humanisedFileName }` (keep existing metadata when sha is unchanged, so a re-publish does not blank the description before the workflow runs), delete the old search doc if the sha changed, `claimAddress`, PublishFile `success`, then (pdf) `startPdfText(...)`.
  - `claimAddress({ sql, typesense, env, siteId, appPath, path })`: for every other Blob at `appPath` with a higher `pageRank` than `path`, set `app_path = NULL, metadata = NULL` and remove its search document.
  - `startPdfText({ env, siteId, path, sha, size, publishId })`: `env.DOC_CONVERSION_WORKFLOW.create({ id: sha1(siteId:path:sha:publishId), params: { siteId, path, sha, size, publishId, kind: 'pdf-text' } })`; "already exists" → ignore; any other error → `captureError` (no PublishFile error, the page already exists).

- [ ] **Step 1: Failing tests:**
  - `report.pdf` alone → upsert with `app_path '/report'`, title "report"; workflow created with `kind: 'pdf-text'`; PublishFile success.
  - `report.md` Blob already at `/report` → pdf upserted with `app_path NULL`, no workflow, PublishFile success.
  - pdf page exists, then `claimAddress` for `report.md` → pdf row gets `app_path NULL, metadata NULL`, its Typesense doc deleted.
  - pdf re-uploaded with a new sha → old Typesense doc deleted before the workflow starts.
  - same sha re-published → metadata not overwritten; workflow started (new publishId).
  - workflow create throws a non-duplicate error → `captureError` called, PublishFile still `success`.
  - `Q3_report-final.pdf` → title "Q3 report final".
- [ ] **Step 2:** `pnpm --filter cloudflare-worker test` → FAIL.
- [ ] **Step 3:** Implement. In `handleMessage`, route `isFilePagePath(path)` before `!isMarkdownPage(path)`; DeleteObject needs no change.
- [ ] **Step 4:** Tests pass (whole worker suite).
- [ ] **Step 5:** Commit `feat(worker): PDFs become pages; one page per address`.

### Task 3: Worker: PDF text extraction in the workflow

**Files:**
- Create: `apps/cloudflare-worker/src/pdf-text.js`
- Modify: `apps/cloudflare-worker/src/doc-conversion-workflow.js` (branch on `event.payload.kind === 'pdf-text'`), `apps/cloudflare-worker/package.json` (add `unpdf`)
- Test: `apps/cloudflare-worker/test/unit/pdf-text.test.js`; fixtures `test/fixtures/pdf/text.pdf`, `test/fixtures/pdf/scanned.pdf` (copy `small.pdf`/`scanned.pdf` from `/private/tmp/claude-501/-Users-rgrp-src-flowershow-flowershow/c735c3be-36a8-474c-b6fe-e9b8c6900afe/scratchpad/pdf-spike/pdfs/`, or `content/flowershow-app/assets/sample.pdf`)

**Interfaces:**
- Produces:
  - `extractPdfText(bytes: Uint8Array): Promise<{ text: string, title: string | null }>` (unpdf `getDocumentProxy`, `extractText(..., { mergePages: true })`, `getMeta().info.Title`; whitespace collapsed).
  - `indexPdfText({ storage, sql, typesense, env, siteId, path, sha })`: read bytes (`readFileBytes`; `TOO_LARGE`/over 25 MB → return quietly); sha mismatch or NOT_FOUND → return; extract; `title = sensibleTitle(pdfTitle) ?? humanisedFileName`; `description` = first ~200 chars cut at a word boundary (omit if no text); `UPDATE "Blob" SET metadata = COALESCE(metadata,'{}'::jsonb) || ${json} WHERE site_id AND path AND sha AND app_path IS NOT NULL RETURNING id`; no row → return; else upsert Typesense doc `{ title, description, content: text.slice(0, 100_000) }` and `revalidateSite`.
  - `sensibleTitle(t)`: trimmed, 3–200 chars, not a file name (`/\.(pdf|docx?|indd)$/i`), not `untitled`/`Microsoft Word - …` prefix stripped → else null.
- [ ] **Step 1: Failing tests:** text fixture → non-empty text and title; scanned → `text === ''`, no throw; `indexPdfText` with sha mismatch → no UPDATE; with matching row → UPDATE called with title+description and Typesense upsert with content ≤ 100 000 chars; UPDATE returns no row → no Typesense call; empty text → no description, Typesense doc still upserted (title only); `sensibleTitle('Microsoft Word - Q3.docx') === null`, `sensibleTitle('Annual Report 2025') === 'Annual Report 2025'`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; workflow step `'pdf-text'` with `RETRY`; on final failure `captureError(source: 'worker_pdf_text')` and return (no PublishFile change).
- [ ] **Step 4:** Tests pass; `pnpm --filter cloudflare-worker exec wrangler deploy --dry-run --outdir /tmp/x -c wrangler.flowershow.toml` (or the repo's usual dry-run) builds.
- [ ] **Step 5:** Commit `feat(worker): extract PDF text for search and description`.

### Task 4: App: resolve and rank file pages

**Files:**
- Modify: `apps/flowershow/lib/converted-blob.ts` (`pickBlobForSlug` ranks by `pageRank` first, then the existing index/README rule), `apps/flowershow/server/api/routers/site.ts` (`getBlob`: drop file-page candidates when the slug is `/tags`, a changelog folder URL, or a folder with any page under `${slug}/`)
- Test: `apps/flowershow/lib/converted-blob.test.ts`, a new focused test for the getBlob rule if `site.ts` has a test harness; otherwise extract `filePageYieldsTo(slug, sitePaths): boolean` into `lib/file-page.ts` with tests.

**Interfaces:**
- Produces: `filePageYieldsTo(slug: string, sitePaths: string[]): boolean` in `apps/flowershow/lib/file-page.ts`.
- [ ] **Step 1: Failing tests:** `pickBlobForSlug([pdf, md])` → md; `[pdf, docx]` → docx; `[README.md, index.pdf…]` n/a (pdf never at a folder slug); `filePageYieldsTo('/blog', ['blog/a.md','blog.pdf']) === true`; `filePageYieldsTo('/tags', ['tags.pdf']) === true`; `filePageYieldsTo('/changelog', ['changelog.pdf']) === true`; `filePageYieldsTo('/report', ['report.pdf']) === false`.
- [ ] **Step 2–4:** FAIL → implement → PASS (`pnpm --filter flowershow test:unit -- converted-blob file-page`).
- [ ] **Step 5:** Commit `feat(app): rank and resolve file pages`.

### Task 5: App: PDF viewer improvements (page and embeds)

**Files:**
- Modify: `apps/flowershow/components/public/mdx/pdf-viewer.tsx` (+ its CSS wherever `.pdf-viewer` is styled; grep)
- Test: a Storybook story or unit test only if the component already has one; otherwise covered by Task 7 e2e.

**Interfaces:**
- Produces: `PdfViewer({ src, showHeader = true, onNumPages? }: { src: string; showHeader?: boolean; onNumPages?: (n: number) => void })`.
- [ ] **Step 1:** Worker from `new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()`; confirm `pdfjs-dist` version equals react-pdf's (`pnpm why pdfjs-dist`).
- [ ] **Step 2:** Fit width: measure the scroll area with `ResizeObserver`, pass `width` to `<Page>`.
- [ ] **Step 3:** Lazy pages: placeholder of the first page's aspect ratio for each page; render `<Page>` only when an `IntersectionObserver` (rootMargin `800px`) has seen it.
- [ ] **Step 4:** `renderTextLayer` on (import `react-pdf/dist/Page/TextLayer.css`); annotation layer stays off; pass `options={{ isEvalSupported: false }}` (memoised).
- [ ] **Step 5:** `pnpm --filter flowershow build` compiles (worker asset emitted); check an embed page locally renders (or rely on Task 7).
- [ ] **Step 6:** Commit `feat(app): PDF viewer fits width, renders lazily, selectable text, self-hosted worker`.

### Task 6: App: the PDF file page, sidebar, sitemap, search, uploads

**Files:**
- Create: `apps/flowershow/components/public/file-page.tsx` (`FilePageHeader` + `PdfFilePage`)
- Modify: `apps/flowershow/app/(public)/site/[user]/[project]/[[...slug]]/page.tsx` (branch on `isFilePagePath(blob.path)`: no `getBlobContent`, no ToC, no listing/annotations/page actions/raw link; render the header + viewer in `BlogLayout`), sidebar query in `server/api/routers/site.ts` (~1242: include `PAGE_EXTENSIONS` file pages with `appPath` not null), raw SQL in `site.ts` ~1349–1382 and home fallback ~1584 (file pages excluded from the home fallback), sitemap route (add `pdf` with `app_path IS NOT NULL`), `lib/resolve-link.ts` `searchHitUrl` (file page → its slug), upload checks accepting a PDF alone: `app/api/sites/publish-anon/route.ts`, `components/home/drop-zone.tsx`, `components/dashboard/onboarding/import-files-modal.tsx`, `app/(cloud)/dragndrop/page.tsx` copy, `lib/mcp/server.ts` description; RSS and listings stay md-like only (verify they do not pick up pdf).
- Test: existing unit tests for touched helpers (`resolve-link.test.ts`, `listing/*.test.ts` stay green; add `searchHitUrl('report.pdf') → '/report'`), and a sitemap assertion in Task 7.

**Interfaces:**
- Consumes: `PdfViewer` (Task 5), `isFilePagePath`, `PAGE_EXTENSIONS`.
- Produces: `FilePageHeader({ title, kind: 'PDF' | 'CSV' | 'TSV', size: number, detail?: string, downloadHref: string })` (download is `<a href download>`; size formatted like `2.3 MB`), `PdfFilePage({ title, size, src })` (header shows `N pages` once the viewer reports it).
- Download/viewer href: the same raw path the existing "View raw" link and `![[x.pdf]]` embeds use (`/{blob.path}` URL-encoded per segment on the site host; check how the pdf embed builds its `src` and reuse that helper).
- [ ] **Step 1:** Add the `searchHitUrl` test → FAIL → implement → PASS.
- [ ] **Step 2:** Implement page branch and components; `<head>` title/description come from `metadata` already.
- [ ] **Step 3:** Update sidebar, sitemap, home fallback, uploads, MCP copy.
- [ ] **Step 4:** `pnpm --filter flowershow test:unit` and `pnpm --filter flowershow exec tsc --noEmit` and `pnpm --filter flowershow lint` pass.
- [ ] **Step 5:** Commit `feat(app): PDF file pages`.

### Task 7: e2e

**Files:**
- Add fixture `apps/flowershow/e2e/fixtures/test-site/PDFs/Annual Report.pdf` (copy `content/flowershow-app/assets/sample.pdf`), seed support in `e2e/helpers/seed.ts` (file pages get `appPath` and `metadata: { title, description }`), spec `e2e/specs/pdf-pages.spec.ts` (pattern: `word-documents.spec.ts`).
- [ ] **Step 1:** Spec: `/PDFs/Annual+Report` shows h1 "Annual Report", a Download link whose href ends `Annual%20Report.pdf`, at least one rendered `.react-pdf__Page canvas`; sitemap contains `/PDFs/Annual+Report`; `GET /PDFs/Annual%20Report.pdf` → 200 and body starts `%PDF`; at 390 px width the first page canvas is no wider than the viewport.
- [ ] **Step 2:** Run per `apps/flowershow/e2e` README (or CI); fix until green.
- [ ] **Step 3:** Commit `test(e2e): PDF file pages`.

### Task 8: fl CLI counts documents as content

**Files:** `apps/cli/internal/files/files.go` (~409–422 `ValidateFiles`), its `_test.go`.
- [ ] **Step 1:** Failing test: a file set with only `report.pdf` (and one with only `data.csv`, `notes.docx`) produces no "No markdown or html files found" warning.
- [ ] **Step 2–4:** Treat `.docx .pdf .csv .tsv` as content alongside md/mdx/html; `go test ./...` in `apps/cli` passes.
- [ ] **Step 5:** Commit `fix(cli): count Word, PDF and CSV files as content`.

### PR 1 close

- Docs: `content/flowershow-app/docs/guides/publish-pdf-and-csv-files.md` (PDF part; use the `write-tutorial` skill), update `docs/reference/supported-file-types.md` and `docs/sitemap.md`; ADR 0018 "File pages" (short, links the design). Changelog entry after deploy, with a screenshot from production.
- Open PR (`Fixes` none; references `flowershow-eiz.14`, `flowershow-eiz.8`), independent Opus review per `docs/agents/review.md`, CI + e2e green, merge.
- Deploy: app (Vercel on merge) → worker staging → publish a test PDF to a throwaway `fl` site on staging/production, including a large (~20 MB) PDF to check worker memory → worker production. Ask Rufus before any step that looks risky.

## PR 2: CSV/TSV pages (`flowershow-eiz.11`)

### Task 9: Core + worker

- Add `csv`, `tsv` to `FILE_PAGE_EXTENSIONS`; tests for slugs and ranks.
- Worker `processFilePage`: for csv/tsv, read the head (`hashGitBlobStream(stream, size, 64 * 1024)`), parse the header row with papaparse (`preview: 1`, `delimiter: '\t'` for tsv), set `metadata = { title, description: 'Table with columns: a, b, c' }` (description truncated to ~200 chars; omitted if no header), upsert Typesense `{ title, description, content: '' }`; no workflow.
- Tests: header parsed; tsv; garbage bytes → page with title only; collision with `data.pdf` (pdf wins).

### Task 10: App + e2e + docs

- `CsvFilePage({ title, size, src, delimiter })` using `FlatUiTable` with `data={{ url: src }}`, height filling the content area (min 500 px, `70vh`), overflow scroll; note when `size > 5132288`: "Showing the rows in the first 5 MB. Download the file for all of them."; `parsingConfig.delimiter` `'\t'` for tsv.
- Sitemap and sidebar already generic via `PAGE_EXTENSIONS`/`isFilePagePath`; extend the sitemap SQL to csv/tsv.
- e2e: `/Data/Cities` table shows a header cell and a known value; sort by clicking a header changes the first row; `/Data/Cities.csv` returns the file.
- Docs guide CSV section; extend the changelog entry if within a few days, else a new one.
- PR, review, merge; deploy app → worker as above.
