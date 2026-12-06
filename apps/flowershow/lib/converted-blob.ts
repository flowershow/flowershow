import { pageRank } from '@flowershow/core';

const INDEX_RE = /(?:^|\/)index\.(?:mdx?|docx)$/;
const FOLDER_INDEX_RE = /(?:^|\/)(?:readme|index)\.(?:mdx?|docx)$/i;

/**
 * Pick the page for a slug shared by several Blobs (`getBlob` tie-break):
 * best `pageRank` first (md/mdx/canvas, docx, pdf, csv, tsv), then index.*
 * over a folder index (README.*) over the first candidate. Adding
 * `report.pdf` next to `report.md` never takes over the page.
 */
export function pickBlobForSlug<T extends { path: string }>(
  candidates: T[],
): T | undefined {
  const best = Math.min(...candidates.map((b) => pageRank(b.path)));
  const pool = candidates.filter((b) => pageRank(b.path) === best);
  return (
    pool.find((b) => INDEX_RE.test(b.path)) ??
    pool.find((b) => FOLDER_INDEX_RE.test(b.path)) ??
    pool[0]
  );
}
