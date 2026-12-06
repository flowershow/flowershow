export const SANDBOX_CSP =
  "sandbox; default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; media-src 'self'";

/**
 * `{ key, siteId, gated }` from a request pathname, or null when the path is not an object key.
 * gated = second segment is anything but 'assets' (old syncs also left <siteId>/<branch>/raw/* objects). Decodes once; rejects bad percent-encoding, empty segments,
 * '.' and '..'.
 */
export function parseObjectPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname.replace(/^\//, ''));
  } catch {
    return null;
  }
  const segments = decoded.split('/');
  if (segments.length < 2) return null;
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return { key: segments.join('/'), siteId: segments[0], gated: segments[1] !== 'assets' };
}

/** Headers for an R2 object response (ADR 0013 sandbox headers plus caching). */
export function responseHeaders(object) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.get('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
  headers.set('ETag', object.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (headers.get('Content-Type').split(';')[0].trim().toLowerCase() !== 'application/pdf') {
    headers.set('Content-Security-Policy', SANDBOX_CSP);
  }
  // One hour: Vercel's image optimizer keeps its copy for the upstream max-age, so this bounds how
  // long an image fetched while a site was public stays reachable. ?v= still busts the CDN.
  headers.set('Cache-Control', 'public, max-age=3600');
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Content-Range, Content-Length, ETag, Accept-Ranges');
  return headers;
}

/** 412 when If-Match / If-Unmodified-Since was sent (evaluated first, RFC 9110), else 304. */
export function failedPreconditionStatus(h) {
  return h.has('If-Match') || h.has('If-Unmodified-Since') ? 412 : 304;
}
