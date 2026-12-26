export const RESTRICTED_PREFIX = '_restricted';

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
  // `.env` files are never served; templates such as `.env.example` are. Same rule as isEnvFile in packages/core.
  if (decoded.split(/[\\/]/).some((s) => /^\.env(\.[\s\S]*)?$/i.test(s) && !/\.(example|sample|template|dist)$/i.test(s))) return null;
  // `_restricted/<siteId>` marker objects are never served.
  if (segments[0] === RESTRICTED_PREFIX) return null;
  return { key: segments.join('/'), siteId: segments[0], gated: segments[1] !== 'assets' };
}

export const MAX_CACHE_SECONDS = 3600;

/**
 * The object's own Cache-Control when it is exactly what uploads write (`max-age=N, must-revalidate`,
 * N = 0 or 300) with N at most an hour, else `public, max-age=3600`. An allowlist, not a parser:
 * presigned uploads do not sign Cache-Control, so the stored value is client-chosen and could add
 * s-maxage or stale-* directives. Vercel's image optimizer keeps its copy for the upstream max-age,
 * so the cap bounds how long a file fetched while a site was public stays reachable; it also covers
 * derived objects stored as a year, immutable. ?v= still busts the CDN.
 */
export function cappedCacheControl(value) {
  const match = /^max-age=(\d+), must-revalidate$/.exec(value ?? '');
  if (match && Number(match[1]) <= MAX_CACHE_SECONDS) return value;
  return `public, max-age=${MAX_CACHE_SECONDS}`;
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
  headers.set('Cache-Control', cappedCacheControl(headers.get('Cache-Control')));
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Content-Range, Content-Length, ETag, Accept-Ranges');
  return headers;
}

/** 412 when If-Match / If-Unmodified-Since was sent (evaluated first, RFC 9110), else 304. */
export function failedPreconditionStatus(h) {
  return h.has('If-Match') || h.has('If-Unmodified-Since') ? 412 : 304;
}

/** How long a site's restricted/public verdict is reused; bounds how stale a protection change can be. */
export const VERDICT_TTL_MS = 60_000;
const VERDICT_MAX_ENTRIES = 1000;

/** Per-isolate cache of `siteId -> { restricted, expires }`. */
export const verdicts = new Map();

/**
 * True when the `_restricted/<siteId>` marker object exists in the bucket. Cached for
 * VERDICT_TTL_MS per isolate. Throws if R2 does (the caller fails closed).
 */
export async function isRestricted(bucket, siteId, now = Date.now()) {
  const hit = verdicts.get(siteId);
  if (hit && hit.expires > now) return hit.restricted;
  const restricted = (await bucket.head(`${RESTRICTED_PREFIX}/${siteId}`)) !== null;
  if (verdicts.size >= VERDICT_MAX_ENTRIES) {
    for (const [k, v] of verdicts) if (v.expires <= now) verdicts.delete(k);
    if (verdicts.size >= VERDICT_MAX_ENTRIES) verdicts.clear();
  }
  verdicts.set(siteId, { restricted, expires: now + VERDICT_TTL_MS });
  return restricted;
}
