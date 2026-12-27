import type { SiteConfig } from '@/components/types';
import { parseImagePosition } from '@/lib/social-card-style';
import { type CardImage, resolveCardImage } from '@/lib/social-preview';
import { api } from '@/trpc/server';

/**
 * The page's and the site's card pictures, resolved the same way by page
 * metadata and the /_og route (so both compute the same `v`). Queries the
 * site's files only when there is an `image` to resolve. Public sites only:
 * protected sites never get a picture.
 */
export async function loadCardImages(a: {
  siteId: string;
  siteUrl: string;
  blob: { path: string; metadata: unknown } | null;
  siteConfig: SiteConfig | null;
}): Promise<{ pageImage: CardImage | null; siteImage: CardImage | null }> {
  const metadata = (a.blob?.metadata ?? null) as {
    image?: unknown;
    imagePosition?: unknown;
  } | null;
  const rawPage = metadata?.image;
  const rawSite = a.siteConfig?.image;
  if (!rawPage && !rawSite) return { pageImage: null, siteImage: null };

  const [files, dimensions] = await Promise.all([
    api.site.getAllBlobPaths
      .query({ siteId: a.siteId })
      .catch(() => [] as string[]),
    api.site.getImageDimensionsMap
      .query({ siteId: a.siteId })
      .catch(() => ({})),
  ]);
  const ctx = {
    siteHostname: new URL(a.siteUrl).host,
    files: files ?? [],
    dimensions: dimensions ?? {},
  };
  // `imagePosition`: the page's applies to whichever picture its card shows;
  // the site's to the site picture on pages that don't set one.
  const pageFocus = parseImagePosition(metadata?.imagePosition);
  const siteFocus =
    pageFocus ?? parseImagePosition(a.siteConfig?.imagePosition);
  const withFocus = (img: CardImage | null, focus: typeof pageFocus) =>
    img && focus ? { ...img, focus } : img;
  return {
    pageImage: withFocus(
      rawPage && a.blob ? resolveCardImage(rawPage, a.blob.path, ctx) : null,
      pageFocus,
    ),
    siteImage: withFocus(
      rawSite ? resolveCardImage(rawSite, 'config.json', ctx) : null,
      siteFocus,
    ),
  };
}
