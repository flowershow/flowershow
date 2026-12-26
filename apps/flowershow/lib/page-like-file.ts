/**
 * Pages whose address ends like a file: `Node.js.md` is the page `/Node.js`.
 * Middleware can't tell it from a file, so it goes to /api/raw. When the site
 * has no such file, that route asks the site for the page with this header,
 * which makes middleware skip the file route. A visitor who sends the header
 * only gets the page, or a 404.
 */
export const RENDER_PAGE_HEADER = 'x-flowershow-render-page';

const FORWARDED = ['cookie', 'user-agent', 'accept-language'];
// They describe the connection or the encoded body, which fetch has decoded.
const DROPPED = [
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
];

/**
 * The page at `url` (on the site's own host), rendered for the reader behind
 * `headers`. Null when the request to the site fails.
 */
export async function fetchPageLikeFile(
  url: string,
  headers: Headers,
): Promise<Response | null> {
  const forwarded = new Headers({
    accept: 'text/html',
    [RENDER_PAGE_HEADER]: '1',
  });
  for (const name of FORWARDED) {
    const value = headers.get(name);
    if (value) forwarded.set(name, value);
  }
  try {
    const page = await fetch(url, {
      headers: forwarded,
      cache: 'no-store',
      // A redirect set for the page, or to the login page, is the visitor's.
      redirect: 'manual',
    });
    const res = new Response(page.body, page);
    for (const name of [...res.headers.keys()]) {
      // Next refuses middleware's own headers from a route (500)
      if (DROPPED.includes(name) || name.startsWith('x-middleware-')) {
        res.headers.delete(name);
      }
    }
    return res;
  } catch (err) {
    console.error('Could not render a page named like a file', { url, err });
    return null;
  }
}
