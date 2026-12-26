/**
 * Sites (by id) whose MDX pages carry their text in the HTML, before the
 * browser renders them (`lib/mdx-static.ts`). Every other site is unchanged.
 * To switch one on or off, edit this list.
 */
const STATIC_MDX_SITES = new Set([
  // The e2e test sites. Real sites have generated ids.
  'e2e-test-site-id',
  'e2e-premium-site-id',
]);

export const hasStaticMdx = (siteId: string) => STATIC_MDX_SITES.has(siteId);
