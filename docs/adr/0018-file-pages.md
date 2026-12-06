# ADR 0018: File pages: the file is the page, with no derived content

**Status**: Accepted (PDF, 2026-12; CSV and TSV to follow)

## Context

Users want "drop in a PDF or a spreadsheet export, get a page". A `.pdf` or `.csv` was a Raw Asset: a download, or an `![[x.pdf]]` embed inside a Markdown page. Word documents became pages by conversion to Markdown (ADR 0017), but converting a PDF jumbles its layout and a scanned PDF has no text. We need a page for these files without breaking existing links and embeds, and without a database migration. Design: `docs/plans/2026-12-05-file-pages-design.md`.

## Decision

- **The file is the Page File, and the page body is a viewer for it.** No derived Markdown or objects in R2, nothing written to the vault. `FILE_PAGE_EXTENSIONS` (`pdf` now; `csv`, `tsv` later) in `@flowershow/core` marks these files. `report.pdf` gets `appPath` `/report` (extension stripped, never a folder index: `index.pdf` is `/index`). The page shows a title, `PDF · N pages · size`, a Download link and the PDF viewer (react-pdf, self-hosted pdf.js worker, pages fit the width and render lazily). The file stays at `/report.pdf`.
- **One page per address, by rank.** md/mdx/canvas > docx > pdf > csv > tsv (`pageRank`). The worker enforces it whatever order files arrive in: a file with a higher-ranked Blob at its address stays a plain download, and giving a file its address demotes any lower-ranked Blob there (clears `appPath`, metadata and search document). The app's `pickBlobForSlug` uses the same rank as a safety net. Losers get no warning.
- **Built-in routes and same-named folders win.** A folder of the same name, `/tags` and changelog folders take the address before a file page.
- **Text extraction is for search and description only.** The queue consumer writes the Blob with a title from the file name, so the page exists at once. `DocConversionWorkflow` then extracts the text and the PDF's own title with unpdf (PDFs up to 25 MB; a larger PDF keeps its page but gets no search document), and merges title and description with a sha-guarded conditional update before writing the search document (text capped at 100 KB). A failure or a scanned PDF leaves the file-name title and never fails the publish.
- **Explicit links stay raw.** `[x](report.pdf)`, `[[report.pdf]]` and `![[report.pdf]]` reach the file as before; `PAGE_FILE_EXTENSIONS` and `matchLinkTarget` are unchanged. The page is linked as `/report`. `[[report]]` reaching the page is deferred.
- **Not in listings or RSS.** File pages are in the sidebar, sitemap and search; `isMarkdownLikePage` still filters listings, RSS, annotations and page actions (and `llms.txt` lists only `.md`/`.mdx`), so PDFs kept in `blog/` for embeds don't become posts. No frontmatter, so no title or tag overrides.

## Alternatives considered

- **Convert PDFs to Markdown** (as for Word). Layout jumbles, scanned PDFs give nothing, and the page loses what the reader came for.
- **Render pages to images on the server.** Heavy to run in a Worker, no selectable text, and a second copy of every page to store and keep in sync.
- **A separate workflow class for PDFs.** More wiring and deploy surface for the same shape of work; generalising `DocConversionWorkflow` to a step per extension keeps one place for per-file background work.

## Consequences

- Every publish channel gets PDF pages with no client change, and every existing link and embed keeps working.
- Deploy the app before the worker: the old app would push a PDF Blob with an `appPath` through the Markdown renderer. Roll back in reverse (worker, then app), then run the design's rollback SQL and delete those Blobs' Typesense documents:

  ```sql
  UPDATE "Blob" SET app_path = NULL, metadata = NULL
  WHERE extension IN ('pdf', 'csv', 'tsv') AND app_path IS NOT NULL;
  ```

- The worker bundle is about 1.1 MB gzipped after adding unpdf (the Workers limit is 10 MB).
- No backfill: PDFs already on sites stay downloads until re-published.
- Scanned PDFs are found by title only (no OCR).
- Further formats (CSV, TSV, later XLSX or notebooks) are added to `FILE_PAGE_EXTENSIONS` with a viewer and a rank.
