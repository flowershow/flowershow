import { failedPreconditionStatus, isRestricted, parseObjectPath, responseHeaders } from './gate.js';

const text = (body, status, cacheControl, extra = {}) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain',
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
      ...extra,
    },
  });

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      // CORS preflight reveals nothing, so no marker check.
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range, If-None-Match, If-Modified-Since, If-Match, If-Unmodified-Since, If-Range, Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return text('Method not allowed', 405, 'no-store', { Allow: 'GET, HEAD' });
    }
    const url = new URL(request.url);
    const parsed = parseObjectPath(url.pathname);
    if (!parsed) return text('Not found', 404, 'public, max-age=60');

    if (parsed.gated) {
      let restricted;
      try {
        restricted = await isRestricted(env.BUCKET, parsed.siteId);
      } catch {
        return text('Service unavailable', 503, 'no-store');
      }
      if (restricted) return text('Not found', 404, 'no-store');
    }

    const cacheable = request.method === 'GET' && !request.headers.has('Range');
    const cache = cacheable ? caches.default : null;
    if (cache) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }

    const isHead = request.method === 'HEAD';
    const hasRange = request.headers.has('Range');
    let object;
    try {
      object = isHead
        ? await env.BUCKET.head(parsed.key)
        : await env.BUCKET.get(parsed.key, { onlyIf: request.headers, range: request.headers });
    } catch {
      // R2 throws on an unsatisfiable or malformed Range; anything else is a storage error.
      return hasRange && !isHead
        ? text('Range not satisfiable', 416, 'no-store')
        : text('Storage error', 500, 'no-store');
    }
    if (object === null) return text('Not found', 404, 'public, max-age=60');

    const headers = responseHeaders(object);
    if (!isHead && object.body === undefined) {
      return new Response(null, { status: failedPreconditionStatus(request.headers), headers });
    }

    let status = 200;
    // R2 reports a full-object `range` even when the request had no Range header.
    if (!isHead && object.range && hasRange) {
      const { offset = 0, length, suffix } = object.range;
      const start = suffix !== undefined ? Math.max(object.size - suffix, 0) : offset;
      const rawEnd = suffix !== undefined ? object.size - 1 : start + (length ?? object.size - start) - 1;
      const end = Math.min(rawEnd, object.size - 1);
      headers.set('Content-Range', `bytes ${start}-${end}/${object.size}`);
      status = 206;
    }
    if (isHead) headers.set('Content-Length', String(object.size));
    const body = isHead ? null : object.body;
    const response = new Response(body, { status, headers });
    if (cache && status === 200) ctx.waitUntil(cache.put(request, response.clone()));
    return response;
  },
};
