import { env, SELF } from 'cloudflare:test';
import worker from '../../src/worker.js';
import { verdicts } from '../../src/gate.js';
import { beforeAll, describe, expect, it } from 'vitest';

const get = (path, init) => SELF.fetch(`https://r2.flowershow.app${path}`, init);

const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });

beforeAll(async () => {
  const md = { httpMetadata: { contentType: 'text/markdown' } };
  await env.BUCKET.put('pub/main/raw/a.md', 'hello', md);
  await env.BUCKET.put('priv/main/raw/a.md', 'secret', md);
  await env.BUCKET.put('priv/assets/logo.png', 'png', {
    httpMetadata: { contentType: 'image/png' },
  });
  await env.BUCKET.put('_restricted/priv', '');
});

describe('r2 gate worker', () => {
  it('serves a public object with nosniff, sandbox and etag', async () => {
    const r = await get('/pub/main/raw/a.md');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('hello');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('etag')).toBeTruthy();
    expect(r.headers.get('content-type')).toBe('text/markdown');
  });
  it('404s main/ objects of a restricted site, even when the object exists', async () => {
    const r = await get('/priv/main/raw/a.md');
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(await r.text()).toBe('Not found');
  });
  it('404s .env files, also when a copy is cached, and serves templates', async () => {
    const paths = ['.env', '.ENV', 'app/.env.local', '.env/a.txt'];
    for (const p of [...paths, '.env.example']) await env.BUCKET.put(`pub/main/raw/${p}`, 'value');
    await env.BUCKET.put('pub/old-branch/raw/.env', 'value');
    const url = 'https://r2.flowershow.app/pub/main/raw/.env';
    await caches.default.put(url, new Response('value', { headers: { 'Cache-Control': 'public, max-age=3600' } }));
    for (const p of [...paths, '%2eenv', 'app%2F.env.local', '.env?v=1']) {
      const r = await get(`/pub/main/raw/${p}`);
      expect(r.status, p).toBe(404);
      expect(await r.text()).toBe('Not found');
    }
    expect((await get('/pub/main/raw/.env', { method: 'HEAD' })).status).toBe(404);
    expect((await get('/pub/old-branch/raw/.env')).status).toBe(404);
    expect((await get('/pub/main/raw/.env.example')).status).toBe(200);
  });
  it('404s encoded variants of a restricted site key', async () => {
    expect((await get('/%70riv/main/raw/a.md')).status).toBe(404);
  });
  it('serves assets/ of a restricted site', async () => {
    expect((await get('/priv/assets/logo.png')).status).toBe(200);
  });
  it('returns 304 on a matching If-None-Match', async () => {
    const etag = (await get('/pub/main/raw/a.md?x=1')).headers.get('etag');
    const r = await get('/pub/main/raw/a.md?x=2', { headers: { 'If-None-Match': etag } });
    expect(r.status).toBe(304);
    expect(r.headers.get('etag')).toBe(etag);
  });
  it('returns 206 for a Range request', async () => {
    const r = await get('/pub/main/raw/a.md', { headers: { Range: 'bytes=1-3' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 1-3/5');
    expect(await r.text()).toBe('ell');
  });
  it('405 for POST', async () => {
    const r = await get('/pub/main/raw/a.md', { method: 'POST' });
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('GET, HEAD');
  });
  it('versioned URL also gets the one-hour TTL, no immutable', async () => {
    const r = await get('/pub/main/raw/a.md?v=abc');
    expect(r.headers.get('cache-control')).toBe('public, max-age=3600');
  });
  it("keeps the object's own short Cache-Control", async () => {
    await env.BUCKET.put('pub/main/raw/img.png', 'png', {
      httpMetadata: { contentType: 'image/png', cacheControl: 'max-age=300, must-revalidate' },
    });
    const r = await get('/pub/main/raw/img.png');
    expect(r.headers.get('cache-control')).toBe('max-age=300, must-revalidate');
  });
  it('GET carries CORS headers', async () => {
    const r = await get('/pub/main/raw/a.md?cors=1');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
  });
  it('OPTIONS answers 204 with CORS headers', async () => {
    const r = await get('/priv/main/raw/a.md', { method: 'OPTIONS' });
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    expect(r.headers.get('access-control-allow-headers')).toBe(
      'Range, If-None-Match, If-Modified-Since, If-Match, If-Unmodified-Since, If-Range, Content-Type',
    );
    expect(r.headers.get('access-control-max-age')).toBe('86400');
  });
  it('404s legacy raw/ objects of a restricted site under other branches', async () => {
    await env.BUCKET.put('priv/master/raw/x.md', 'old', { httpMetadata: { contentType: 'text/markdown' } });
    const r = await get('/priv/master/raw/x.md');
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('encoded public id serves the object; dot segments 404', async () => {
    expect((await get('/%70ub/main/raw/a.md')).status).toBe(200);
    expect((await get('/priv/main/raw/%2e%2e/x')).status).toBe(404);
  });
  it('404s a missing object with a short cache', async () => {
    const r = await get('/pub/main/raw/missing.md');
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('public, max-age=60');
  });

  it('gate runs before the cache: restricting a cached site 404s immediately', async () => {
    await env.BUCKET.put('pub2/main/raw/a.md', 'x', { httpMetadata: { contentType: 'text/markdown' } });
    expect((await get('/pub2/main/raw/a.md')).status).toBe(200);
    let hit;
    for (let i = 0; i < 20 && !hit; i++) {
      hit = await caches.default.match('https://r2.flowershow.app/pub2/main/raw/a.md');
      if (!hit) await new Promise((r) => setTimeout(r, 25));
    }
    expect(hit).toBeTruthy();
    await env.BUCKET.put('_restricted/pub2', '');
    verdicts.clear(); // the verdict is cached for a minute; skip the wait
    const r = await get('/pub2/main/raw/a.md');
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('503 when the marker lookup throws', async () => {
    const fakeEnv = {
      BUCKET: {
        head: async () => {
          throw new Error('r2 down');
        },
      },
    };
    const r = await worker.fetch(new Request('https://r2.flowershow.app/down/main/raw/a.md'), fakeEnv, ctx());
    expect(r.status).toBe(503);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('never serves the _restricted/ markers', async () => {
    await env.BUCKET.put('_restricted/x/y', '');
    expect((await get('/_restricted/priv')).status).toBe(404);
    expect((await get('/_restricted/x/y')).status).toBe(404);
    expect((await get('/%5Frestricted/priv')).status).toBe(404);
  });
  it('caches the verdict for a minute', async () => {
    let heads = 0;
    const fakeEnv = {
      BUCKET: {
        head: async () => {
          heads++;
          return null;
        },
        get: async () => null,
      },
    };
    const req = () => new Request('https://r2.flowershow.app/cached/main/raw/a.md');
    await worker.fetch(req(), fakeEnv, ctx());
    await worker.fetch(req(), fakeEnv, ctx());
    expect(heads).toBe(1);
  });
  it('416 when R2 throws on a Range request, 500 otherwise', async () => {
    const fakeEnv = { BUCKET: { get: async () => { throw new Error('boom'); } } };
    const ranged = await worker.fetch(
      new Request('https://r2.flowershow.app/pub/assets/x', { headers: { Range: 'bytes=99-' } }),
      fakeEnv,
      ctx(),
    );
    expect(ranged.status).toBe(416);
    const plain = await worker.fetch(new Request('https://r2.flowershow.app/pub/assets/x'), fakeEnv, ctx());
    expect(plain.status).toBe(500);
    expect(await plain.text()).toBe('Storage error');
    expect(plain.headers.get('cache-control')).toBe('no-store');
  });
  it('412 on a failed If-Match, 304 on If-None-Match', async () => {
    const etag = (await get('/pub/main/raw/a.md?x=3')).headers.get('etag');
    const r = await get('/pub/main/raw/a.md?x=4', { headers: { 'If-Match': '"nope"' } });
    expect(r.status).toBe(412);
    const ok = await get('/pub/main/raw/a.md?x=5', { headers: { 'If-None-Match': etag } });
    expect(ok.status).toBe(304);
    const both = await get('/pub/main/raw/a.md?x=6', {
      headers: { 'If-Match': '"nope"', 'If-None-Match': etag },
    });
    expect(both.status).toBe(412);
  });
  it('HEAD returns headers and Content-Length, no body', async () => {
    const r = await get('/pub/main/raw/a.md', { method: 'HEAD' });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-length')).toBe('5');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await r.text()).toBe('');
  });
  it('404s double-slash and encoded-slash paths', async () => {
    expect((await get('//priv/main/raw/a.md')).status).toBe(404);
    expect((await get('/priv/main/raw//a.md')).status).toBe(404);
    expect((await get('/priv%2Fmain/raw/a.md')).status).toBe(404);
  });
});
