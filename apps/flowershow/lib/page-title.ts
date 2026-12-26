import { frontmatterText } from '@/lib/utils';

/**
 * The page's title as shown in its heading and `<title>`, or undefined when it
 * has none. Publishing stores the file name as the title of a page without a
 * title or heading. For the home page that is only "README" or "index", so the
 * site's name stands in. Never drop the heading instead: the theme hides a
 * leading h1 in the text, expecting the title above it.
 */
export function displayTitle(
  metadata: { title?: unknown } | null | undefined,
  slug: string,
  siteName: string,
): string | undefined {
  const title = frontmatterText(metadata?.title);
  if (slug === '/' && title && /^(readme|index)$/i.test(title)) {
    return siteName.trim() || title;
  }
  return title;
}
