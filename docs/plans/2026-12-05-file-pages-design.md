# File pages: show PDF and CSV files as site pages

**Status:** approved by Rufus 2026-12-06. Reviewed once by an independent Opus reviewer; its findings are folded in (see "Review changes"). Bead `flowershow-eiz.13` (design), then `flowershow-eiz.14` (PDF), `flowershow-eiz.11` (CSV), `flowershow-eiz.8` (fl CLI). Brief: `docs/plans/2026-11-19-file-pages-brief.md`. Builds on ADR 0017 (Word documents).

## Intent

"Drop in a PDF or a spreadsheet export, get a page." `report.pdf` gets a page at `/report` and `data.csv` a page at `/data`, with the site's navbar, sidebar and footer, a title, the file shown in a viewer, and a download button. The file is the page; nothing is converted to Markdown. `/report.pdf` and `/data.csv` keep serving the raw file.

## Goals

- A PDF, CSV or TSV published by any channel (dashboard, `fl`, drag-and-drop, GitHub, MCP, Obsidian) becomes a page on production, with no client change.
- PDF page: navbar, title, page count and size, a download button, a viewer that fits the screen on desktop and phone, selectable text.
- CSV/TSV page: navbar, title, column summary, download button, a sortable, filterable table.
- File pages appear in site search, the sitemap and the sidebar, with a description.
- Every existing link and embed keeps working exactly as now: `[x](report.pdf)`, `[[report.pdf]]` and `![[report.pdf]]` still reach the file. Link to the page as `/report`.

## Non-goals (v1)

- Converting PDFs to Markdown (layout jumbles; scanned PDFs have no text). Rufus, 19 Nov.
- Backfilling files already on sites: they stay downloads until re-published. Rufus, 19 Nov.
- Frontmatter for file pages (title, tags, description overrides).
- File pages in `layout: list` listings and RSS: PDFs and CSVs kept in `blog/` for embeds would turn into posts.
- `[[report]]` (no extension) reaching a PDF page: it would change which file today's wiki-links pick, and point at pages that don't exist yet for files not re-published. Later, by resolving wiki-links via `appPath`.
- File pages as folder indexes (`index.pdf` as a home page).
- OCR for scanned PDFs; CSV cell values in search.
- XLSX, PPTX, ipynb. The same "file page" shape fits them later.
- Annotations, comments, "copy as Markdown" and `llms.txt` for file pages.

## Design

### One concept: a File Page

Word documents are **converted pages**: the file is the Page File and the body is derived Markdown (ADR 0017). PDFs and CSVs are **file pages**: the file is the Page File and the body is a viewer for the file itself. No derived objects in R2, nothing written to the vault.

In `@flowershow/core` (next to `convertible.ts`):

- `FILE_PAGE_EXTENSIONS = ['pdf', 'csv', 'tsv']`, `isFilePagePath(path)`.
- `pageSlugFromPath` / `computeAppPath` give a slug for file pages too: `report.pdf` → `/report`, the extension stripped and nothing else (`index.pdf` → `/index`, never the folder index).
- `isMarkdownLikePage` keeps its meaning (has Markdown content: md, mdx, docx) and stays the filter for listings, RSS, annotations and page actions. A new `PAGE_EXTENSIONS` (markdown-like plus file pages) is used only where file pages should appear: sidebar, sitemap, search hits, the page route.
- `PAGE_FILE_EXTENSIONS` (md, mdx, canvas) and `matchLinkTarget` stay unchanged, so every existing link resolves as today.

### Which file wins a shared address

One rank: **written pages beat converted pages beat file pages**, i.e. md/mdx/canvas > docx > pdf > csv > tsv. The loser stays a plain download at its own URL, with no warning (as for Word). `report.md` linking `[the full report](report.pdf)` next to it is the common case, and it keeps working.

The worker keeps at most one page per address, whatever order files arrive in: before it gives a file an `appPath` it checks for a higher-ranked Blob at that address (if found, the file stays a download), and it clears `appPath`, metadata and the search document of any lower-ranked Blob there. So `report.md` added after `report.pdf`, or both in one publish, ends with one page, listed once in sitemap, sidebar and search. The app's `pickBlobForSlug` uses the same rank (before its index/README rule) as a safety net.

A file page also loses to any route the app already serves at that address: a folder of the same name (`blog.pdf` next to `blog/`), `/tags`, and changelog folders. The page route checks those before a file page.

### Worker

**PDF.** The queue consumer handles a `.pdf` inline like any non-Markdown file (sha, size) and also sets `appPath` and `metadata.title` (humanised file name, as for Word: `Q3_report-final` → "Q3 report final"), so the page exists as soon as the file is stored. When the sha changed it also deletes the old search document, so a scanned replacement never keeps the old text. It then starts a workflow to extract text, because parsing a large PDF in the shared batch isolate risks an out-of-memory crash that retries unrelated files. The workflow is the existing `DocConversionWorkflow`, generalised to a step per extension, with instance id `siteId:path:sha:publishId` as now (so re-publishing the same bytes extracts again):

1. Reads the PDF (extraction cap 25 MB; larger PDFs still get a page, just no text).
2. Extracts the text and the PDF's own title with **unpdf** (MIT; a serverless build of Mozilla pdf.js). Spike results below.
3. Merges `metadata.title` (the PDF's title if present and sensible, else the humanised file name) and `metadata.description` (first ~200 characters of text) into the Blob with one conditional update (`… WHERE path = $path AND sha = $sha AND app_path IS NOT NULL`), never a full upsert. A file replaced, deleted or demoted meanwhile matches no row, and the workflow stops there.
4. Only if that row matched: writes the Typesense document (text capped at 100 KB to bound memory) and purges the site cache, so page, sidebar and sitemap show the new title.

If extraction fails or the PDF has no text (scanned), the page stays as it is with the file-name title; it never fails the publish. Failures go to PostHog (`source: 'worker_pdf_text'`), not `PublishFile.error`.

**CSV/TSV.** Inline in the queue consumer, no workflow: from the first 64 KB (read while hashing), take the header row with papaparse (MIT, already an app dependency) and write `appPath`, `metadata.title`, `metadata.description` ("Table with columns: name, country, …") and a Typesense document with title and description. A CSV that does not parse still gets a page; the browser shows what it can.

**Delete.** As now: delete the Blob and its Typesense document. No derived prefix to clean.

### App

A file page renders in the normal page layout (navbar, sidebar, footer; no table of contents) with a `FilePage` header and a viewer instead of `renderPageContent`:

```
┌──────────────────────────────────────────────────────────┐
│ Site name        Docs  Blog  About              🔍        │
├─────────────┬────────────────────────────────────────────┤
│ sidebar     │  Q3 report final                           │
│             │  PDF · 14 pages · 2.3 MB     [ ⬇ Download ] │
│             │ ┌────────────────────────────────────────┐ │
│             │ │            page 1 (fits width)         │ │
│             │ │                                        │ │
│             │ └────────────────────────────────────────┘ │
│             │ ┌────────────────────────────────────────┐ │
│             │ │            page 2 …                    │ │
├─────────────┴────────────────────────────────────────────┤
│ footer                                                   │
└──────────────────────────────────────────────────────────┘
```

- **PDF viewer:** the existing react-pdf component, improved for both the page and `![[x.pdf]]` embeds: pages fit the container width (phones too), render only when scrolled near (a 300-page PDF does not draw 300 canvases), text layer on (select and copy). The pdf.js worker is **self-hosted** from the app bundle (`new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)`), not unpkg. Page count comes from the viewer, size from `Blob.size`.
- **CSV viewer:** the existing flat-ui Grid (sort, filter, column types), sized to the content area and scrolling inside its box on phones, reading the file by Range request. Files over 5 MB show the rows from the first 5 MB with a note: "Showing the first 52,000 rows. Download the file for all of them." TSV parses with a tab delimiter.
- **File URL:** today `/report.pdf` answers with a redirect to R2 (public, or presigned on password-protected sites), Checked 2026-12-06: R2 CORS allows any origin and the `Range` header but exposes only `Content-Length`, `Content-Type` and `ETag`, so pdf.js cannot use Range requests and streams the whole file once, following the redirect once. That is how `![[x.pdf]]` embeds already work, password-protected sites included, so v1 keeps the viewer on `/report.pdf` (no change to the URL, no production config change). Exposing `Content-Range` and `Accept-Ranges` for faster first pages of large PDFs is a follow-up.
- `<head>`: title and description from `metadata`; canonical `/report`; the usual site social card.
- Wiring: `page.tsx` branches on `isFilePagePath(blob.path)`; `getBlobContent` is never called for file pages; the "view source" link is replaced by the download button.

### Search, sitemap, sidebar

- **Search:** PDF text and CSV title/columns go to Typesense; hits link to `/report`. Scanned PDFs are found by title only.
- **Sitemap and sidebar:** file pages are listed with their title, like any page.
- **Listings and RSS:** not in v1.
- Hard-coded md/mdx/docx checks to update: `lib/listing/route.ts`, `lib/listing/items.ts`, the raw SQL and home-page fallback in `server/api/routers/site.ts`, the sitemap and RSS routes, `searchHitUrl` in `lib/resolve-link.ts`, `titleFromFileName` in the worker, and the upload checks that require a Markdown file (publish-anon route, drop zone, import modal, drag-and-drop page, MCP publish description), which must accept a PDF or CSV on its own.

### Limits

- Any size of PDF or CSV still publishes and gets a page (current file limits apply). Text extraction stops at 25 MB per PDF; the CSV table reads the first 5 MB; PDF search text is capped at 100 KB.
- Workflow retries as for Word (3 attempts, then give up quietly).

### Safety

- PDFs and CSVs are untrusted. pdf.js runs in the reader's browser with `isEvalSupported: false` and no annotation-layer scripts; JavaScript in PDFs is never executed. Raw files keep the sandbox headers of ADR 0013. Text from files is escaped by React and Typesense, never rendered as HTML.
- CSV cells are text in a grid, never HTML.
- Presigned URLs for password-protected sites are issued only after the site's access check, as `/api/raw` does now.
- Extraction is bounded (size cap, own workflow invocation per file); a failure affects only that file's search text.

## Existing files and rollout

No database migration, no env var. PDF and CSV Blobs already on sites keep `appPath = null` and stay downloads until re-published.

Deploy order as for Word: **app first** (the old app would push a PDF Blob with an `appPath` through the Markdown renderer), then the worker (staging, then production). Rollback in reverse: worker first, then app, then:

```sql
UPDATE "Blob" SET app_path = NULL, metadata = NULL
WHERE extension IN ('pdf', 'csv', 'tsv') AND app_path IS NOT NULL;
```

and delete those Blobs' Typesense documents.

## Order of work

1. **PDF** (`flowershow-eiz.14`): core helpers, worker (inline page, demotion, text workflow), app (file page, viewer improvements, self-hosted worker), search/sitemap/sidebar, upload checks, e2e, docs page and changelog with screenshot. One PR.
2. **CSV/TSV** (`flowershow-eiz.11`): inline worker step, CSV file page, e2e, docs and changelog (extend the PDF entry if within a few days). One PR.
3. **fl CLI** (`flowershow-eiz.8`): count .docx/.pdf/.csv/.tsv as content (no "no markdown files" warning). Small PR alongside 1.

## Unpdf spike

Spike, 2026-12-05 (scratchpad, not committed): unpdf runs in workerd (`wrangler dev --local`, the real worker's compatibility date and `nodejs_compat`) with a plain import, no eval/WASM errors and no font or cmap fetches. `getMeta(pdf).info.Title` gives the PDF title.

| File | Size | Pages | Characters | Time (warm) |
| --- | --- | --- | --- | --- |
| Text PDF | 18 KB | 1 | 2,848 | 7 ms (122 ms cold) |
| Text plus a JPEG every other page | 9.25 MB | 150 | 366,179 | ~250 ms |
| Image only (scanned) | 24 KB | 1 | 0 | 4 ms, empty text, no crash |

Bundle cost about 590 KB gzipped on its own (Workers allow 10 MB on our plan). Peak memory was not measurable locally; the 25 MB cap keeps well inside the 128 MB isolate limit and is checked on staging with a large PDF before production.

## Questions settled here

| Question | Answer |
| --- | --- |
| Name collisions | md/mdx/canvas > docx > pdf > csv > tsv; loser stays a download; one page per address; built-in routes and folders win |
| Explicit `.pdf`/`.csv` links | Stay raw files (Word precedent); all existing links unchanged; link the page as `/report` |
| Size limits | Any size gets a page; extraction 25 MB; table first 5 MB; PDF search text 100 KB |
| Listing/search/sitemap | Search, sitemap and sidebar; not listings or RSS in v1 |
| PDF extractor | unpdf in a worker workflow (works, ~250 ms for 150 pages) |
| pdf.js worker | Self-hosted from the app bundle |
| Mobile | Pages fit width and render lazily; the table scrolls inside its box |

## Review changes (2026-12-05)

Independent review (Opus) found and this draft now fixes: stripping `.pdf`/`.csv` in `matchLinkTarget` would have repointed existing wiki-links and embeds (links left unchanged; `[[report]]` → page deferred); a workflow id without `publishId` plus a full metadata upsert would lose text on re-publish (id keeps `publishId`; the workflow merges with a conditional update); races between the inline page write and the workflow (sha-guarded update, cache purge, old search document removed); collision losers left duplicate addresses in sitemap, sidebar and search (worker demotes lower-ranked Blobs; rank before the index rule); `index.pdf`, `blog.pdf` or `tags.csv` taking over home pages, listings or built-in routes (no folder index; built-in routes win); attachments flooding listings and RSS (left out of both); the viewer following a redirect on every Range request (the server hands it the storage URL; R2 CORS checked); hard-coded md/docx checks, including upload checks that would reject a PDF-only publish; a wrong Typesense limit. Cut: page count in metadata, CSV cell values in search, an "open full screen" button.
