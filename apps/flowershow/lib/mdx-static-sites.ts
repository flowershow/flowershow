/**
 * Sites (by id) whose MDX pages carry their text in the HTML, before the
 * browser renders them (`lib/mdx-static.ts`). Every other site is unchanged.
 * To switch one on or off, edit this list.
 */
const STATIC_MDX_SITES = new Set([
  'cm9jwz3tq0000js0aq0tcya54', // flowershow.app
  // An e2e test site. Real sites have generated ids.
  'e2e-static-mdx-site-id',
]);

export const hasStaticMdx = (siteId: string) => STATIC_MDX_SITES.has(siteId);
