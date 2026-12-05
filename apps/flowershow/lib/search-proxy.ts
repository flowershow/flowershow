export const SEARCH_QUERY_BY = 'title,description,content';
export const SEARCH_MAX_PER_PAGE = 20;
const SEARCH_MAX_PAGE = 100;
const SEARCH_MAX_Q = 256;

export type ProxySearch = {
  collection: string;
  q: string;
  query_by: string;
  page: number;
  per_page: number;
  highlight_full_fields: string;
  snippet_threshold: number;
};

function clampInt(
  value: unknown,
  def: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** The Typesense multi_search body for `siteId` from an untrusted client body, or null when the body is not usable. Only q, page and per_page are read from the client. */
export function buildMultiSearch(
  siteId: string,
  body: unknown,
): { searches: ProxySearch[] } | null {
  if (typeof body !== 'object' || body === null) return null;
  const searches = (body as { searches?: unknown }).searches;
  if (!Array.isArray(searches) || searches.length === 0) return null;
  const first: unknown = searches[0];
  if (typeof first !== 'object' || first === null) return null;
  const { q, page, per_page } = first as Record<string, unknown>;
  if (typeof q !== 'string') return null;
  return {
    searches: [
      {
        collection: siteId,
        q: q.slice(0, SEARCH_MAX_Q),
        query_by: SEARCH_QUERY_BY,
        page: clampInt(page, 1, 1, SEARCH_MAX_PAGE),
        per_page: clampInt(per_page, 10, 1, SEARCH_MAX_PER_PAGE),
        highlight_full_fields: 'title,description',
        snippet_threshold: 30,
      },
    ],
  };
}
