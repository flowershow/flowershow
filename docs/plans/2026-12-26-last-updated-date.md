# Last-updated date in the page header (flowershow-e46, GH #1033)

## Goal
Readers see "Updated 30 Nov 2026" next to authors/date in the page header. Opt-in, frontmatter override, and the date must be honest: a resync or republish must not make every page look new.

## Where the date comes from (first that applies)
1. Frontmatter `updated` (also `lastUpdated`, `modified`, `lastmod`). Text that is not a date is shown as written, as `date` is.
2. A new nullable column `Blob.content_updated_at`, set by a Postgres trigger only when an existing row's `sha` (git blob hash of the content) changes. First publish or first sync: null. Republishing or resyncing identical content: unchanged. Null: nothing is shown.

This is the same for GitHub-synced and directly published sites: both write the content hash, and a push syncs within seconds. A trigger rather than code: it covers every writer, needs no worker deploy and has no deploy-order hazard. No backfill (we do not know past dates).

Known limits (documented): a frontmatter-only edit counts; switching a site between CLI and GitHub with different line endings counts once; a renamed or moved file starts again with no date.

## Opt-in
- Site: `showLastUpdated: true` in config.json or the dashboard toggle (same pattern as `showReadingTime`).
- Page: frontmatter `showLastUpdated: true|false` overrides the site.
- Off by default; frontmatter `updated:` alone does not switch it on, so existing sites do not change.

## Display
- "Updated 30 Nov 2026" (date in the page's locale), `<time dateTime>`, class `page-header-updated`, in the standard page header and the post header. Not on file pages (PDF, CSV), listings, changelog pages or canvas.
- A computed date (2) on the same calendar day as frontmatter `date`, or earlier than it, is hidden. A frontmatter `updated` is always shown.
- Out of scope: sitemap/RSS dates, Bases `file.mtime`.

## Tests, docs
Unit tests for the resolution order (date-only values in UTC); trigger checked against a real Postgres; docs in page-headers reference and config reference; changelog with screenshot.

## Trade-offs considered
- Git last-commit date from the GitHub API at render time (first draft). Dropped after review: it shares the installation's rate limit with sync, a crawl costs one call per page, and history does not follow renames, so a folder reorganisation or formatter commit would make every page look new. A one-off stored backfill for null rows can be added later if GitHub sites want dates for old pages.
- Storing git dates in the worker during sync: needs a worker deploy and backfill, and collides with in-flight worker work.
- `Blob.updated_at`: bumps on any re-processing and on first import.
- File mtime from the CLI or plugin: reset by checkouts and file sync, and needs client releases.

Plan review (Fable, 2026-12-26) applied.
