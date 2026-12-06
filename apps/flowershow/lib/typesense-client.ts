'use client';

import TypesenseInstantSearchAdapter from 'typesense-instantsearch-adapter';

/**
 * Search client for the current site host. Queries go to the same-origin
 * `/_search/multi_search` proxy (behind the site's password gate), never to
 * Typesense directly, so there is no Typesense key in the browser. Call it in
 * the browser only (it reads `window.location`), e.g. inside `useMemo`.
 */
export function createSearchClient() {
  // SSR renders the modal too; the placeholder is never queried (no window,
  // no search) and the client builds its own on hydration.
  const { hostname, port, protocol } =
    typeof window === 'undefined'
      ? { hostname: 'localhost', port: '', protocol: 'http:' }
      : window.location;
  const https = protocol === 'https:';
  const adapter = new TypesenseInstantSearchAdapter({
    server: {
      // Ignored by the proxy, which uses its own server-side key.
      apiKey: 'proxy',
      nodes: [
        {
          host: hostname,
          port: port ? parseInt(port) : https ? 443 : 80,
          protocol: protocol.replace(':', ''),
          path: '/_search',
        },
      ],
    },
    // Only q, page and per_page reach Typesense; the proxy fixes the rest.
    additionalSearchParameters: {
      query_by: 'title,description,content',
    },
  });

  return {
    ...adapter.searchClient,
    // This prevents initial requests when query is empty
    search(requests) {
      if (requests.every(({ params }) => !params?.query)) {
        return Promise.resolve({
          results: requests.map(() => ({
            hits: [],
            nbHits: 0,
            nbPages: 0,
            page: 0,
            processingTimeMS: 0,
            hitsPerPage: 0,
            exhaustiveNbHits: false,
            query: '',
            params: '',
          })),
        });
      }
      return adapter.searchClient.search(requests);
    },
  };
}
