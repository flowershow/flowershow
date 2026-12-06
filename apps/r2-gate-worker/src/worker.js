import { parseObjectPath, responseHeaders } from './gate.js';

const text = (body, status, cacheControl, extra = {}) =>
  new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': cacheControl, ...extra },
  });

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return text('Method not allowed', 405, 'no-store', { Allow: 'GET, HEAD' });
    }
    const url = new URL(request.url);
    const parsed = parseObjectPath(url.pathname);
    if (!parsed) return text('Not found', 404, 'public, max-age=60');

    if (parsed.gated) {
      let restricted;
      try {
        restricted = (await env.RESTRICTED_SITES.get(parsed.siteId)) !== null;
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

    const object = await env.BUCKET.get(parsed.key, {
      onlyIf: request.headers,
      range: request.headers,
    });
    if (object === null) return text('Not found', 404, 'public, max-age=60');

    const headers = responseHeaders(object, { versioned: url.searchParams.has('v') });
    if (object.body === undefined) return new Response(null, { status: 304, headers });

    let status = 200;
    // R2 reports a full-object `range` even when the request had no Range header.
    if (object.range && request.headers.has('Range')) {
      const { offset = 0, length, suffix } = object.range;
      const start = suffix !== undefined ? Math.max(object.size - suffix, 0) : offset;
      const end = suffix !== undefined ? object.size - 1 : start + (length ?? object.size - start) - 1;
      headers.set('Content-Range', `bytes ${start}-${end}/${object.size}`);
      status = 206;
    }
    const body = request.method === 'HEAD' ? null : object.body;
    const response = new Response(body, { status, headers });
    if (cache && status === 200) ctx.waitUntil(cache.put(request, response.clone()));
    return response;
  },
};
