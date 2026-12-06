import { encodeSlug, isMarkdownLikePage } from '@flowershow/core';
import { isChangelogDirName, normalizeDir } from '@/lib/changelog';

const isPagePath = (path: string) =>
  isMarkdownLikePage(path) || /\.(canvas|html)$/i.test(path);

/**
 * A file page (PDF, CSV…) yields its URL to the built-in routes: `/tags`,
 * changelog folder URLs, and any folder that has a page under it. `slug` is the
 * percent-encoded app path (as stored in `appPath`); `sitePaths` are Blob paths without a leading slash.
 */
export function filePageYieldsTo(slug: string, sitePaths: string[]): boolean {
  if (slug === '/tags' || slug.startsWith('/tags/')) return true;
  if (isChangelogDirName(slug)) return true;

  // Slugs are percent-encoded (`encodeSlug`), so compare in encoded space:
  // encode each ancestor folder of every page path and test the slug.
  const target = `/${normalizeDir(slug)}`;
  if (target === '/') return false;
  return sitePaths.some((p) => {
    if (!isPagePath(p)) return false;
    const parts = p.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      if (encodeSlug(`/${parts.slice(0, i).join('/')}`) === target) return true;
    }
    return false;
  });
}
