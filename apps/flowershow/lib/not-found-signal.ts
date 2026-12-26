import { cache } from 'react';
import type { SiteLookupResult } from '@/server/api/types';

/**
 * How the page tells `not-found.tsx` which site it is on. Next renders the
 * not-found element on every page view and gives it no params, so it waits
 * here: the page resolves this with its site when it calls `notFound()`, and
 * with `null` otherwise. The custom 404 page is then only loaded on a real 404.
 * One per request (React `cache`).
 *
 * The page must render whenever the not-found element does, or the element
 * waits for ever: do not add a `loading.tsx` at or below `[[...slug]]` (its
 * prefetch would skip the page). A client navigation that changes only the
 * query keeps the earlier element, so it shows the default 404.
 */
export const notFoundSignal = cache(() => {
  let resolve!: (site: SiteLookupResult | null) => void;
  const promise = new Promise<SiteLookupResult | null>((r) => {
    resolve = r;
  });
  return { promise, resolve };
});
