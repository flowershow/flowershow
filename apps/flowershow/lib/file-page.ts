import { isMarkdownLikePage } from '@flowershow/core';
import { isChangelogDirName, normalizeDir } from '@/lib/changelog';

const isPagePath = (path: string) =>
  isMarkdownLikePage(path) || /\.(canvas|html)$/i.test(path);

/**
 * A file page (PDF, CSV…) yields its URL to the built-in routes: `/tags`,
 * changelog folder URLs, and any folder that has a page under it. `slug` is a
 * decoded app path; `sitePaths` are Blob paths without a leading slash.
 */
export function filePageYieldsTo(slug: string, sitePaths: string[]): boolean {
  if (slug === '/tags' || slug.startsWith('/tags/')) return true;
  if (isChangelogDirName(slug)) return true;

  const dir = normalizeDir(slug);
  if (!dir) return false;
  const prefixes = [`${dir}/`, `${dir.replace(/\+/g, ' ')}/`];
  return sitePaths.some(
    (p) => isPagePath(p) && prefixes.some((pre) => p.startsWith(pre)),
  );
}
