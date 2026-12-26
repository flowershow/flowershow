import { frontmatterText } from '@/lib/utils';

/**
 * The page's title as shown in its heading and `<title>`, or undefined when it
 * has none. Publishing stores the file name as the title of a page without a
 * title or heading; for the home page that is only "README" or "index", which
 * says nothing, so it counts as no title.
 */
export function displayTitle(
  metadata: { title?: unknown } | null | undefined,
  slug: string,
): string | undefined {
  const title = frontmatterText(metadata?.title);
  if (slug === '/' && title && /^(readme|index)$/i.test(title)) {
    return undefined;
  }
  return title;
}
