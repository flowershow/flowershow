// Spike (flwrprd-8ks): Worker entry. Resolves the site once, serves cached
// pages, and otherwise hands over to the Next.js app built by OpenNext.
// @ts-ignore built by `opennextjs-cloudflare build`
import app from '../.open-next/worker.js';
import { dbQuery, stub } from './db-client';
import { pageKey, readPage, storePage } from './page-cache';
import type { RequestState, SiteHead, SpikeEnv } from './types';

export { TestDb } from './test-db';

const SITE_DOMAIN = 'sites.flowershow-spike.example';

async function lookupHead(env: SpikeEnv, host: string): Promise<SiteHead | null> {
  const sub = host.endsWith(`.${SITE_DOMAIN}`)
    ? host.slice(0, -(SITE_DOMAIN.length + 1))
    : null;
  const { rows } = await dbQuery(
    env,
    `SELECT s.id, s.content_version, s.subdomain, s.custom_domain, s.project_name,
            s.privacy_mode, s.token_version, u.username, s.is_temporary, s.expires_at
     FROM "Site" s JOIN "User" u ON u.id = s.user_id
     WHERE ${sub ? 's.subdomain' : 's.custom_domain'} = ?`,
    [sub ?? host],
  );
  const r = rows[0];
  if (!r) return null;
  if (r[8] && r[9] && new Date(r[9] as string) <= new Date()) return null;
  return {
    id: r[0] as string,
    version: r[1] as number,
    subdomain: r[2] as string,
    customDomain: r[3] as string | null,
    projectName: r[4] as string,
    privacyMode: r[5] as string,
    tokenVersion: r[6] as number,
    username: r[7] as string,
    anonymous: r[7] === 'anon',
  };
}

async function admin(req: Request, env: SpikeEnv, url: URL) {
  if (!env.SPIKE_ADMIN_SECRET || req.headers.get('x-spike-secret') !== env.SPIKE_ADMIN_SECRET)
    return new Response('Forbidden', { status: 403 });
  if (url.pathname === '/__spike/script') {
    await stub(env).script(await req.text());
    return new Response('ok');
  }
  if (url.pathname === '/__spike/sql') {
    const list = (await req.json()) as { sql: string; params?: unknown[] }[];
    const out = [];
    for (const q of list) out.push(await stub(env).query(q.sql, q.params ?? []));
    return Response.json(out.map((o) => ({ columns: o.columns, rows: o.rows.slice(0, 50) })));
  }
  if (url.pathname === '/__spike/file') {
    await env.BUCKET.put(url.searchParams.get('key')!, req.body, {
      httpMetadata: { contentType: req.headers.get('content-type') ?? undefined },
    });
    return new Response('ok');
  }
  return new Response('Not found', { status: 404 });
}

export default {
  async fetch(req: Request, baseEnv: SpikeEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/__spike/')) return admin(req, baseEnv, url);
    const state: RequestState = {
      head: null, versions: new Map(), queries: 0, rowsRead: 0, dbBytes: 0,
      memHits: 0, r2Hits: 0, misses: 0,
    };
    const env: SpikeEnv = { ...baseEnv, REQ: state };
    const started = Date.now();
    const log = (outcome: string, status: number) =>
      console.log(JSON.stringify({
        spike: outcome, status, path: url.pathname, ms: Date.now() - started,
        version: state.head?.version, queries: state.queries, rowsRead: state.rowsRead,
        dbBytes: state.dbBytes, mem: state.memHits, r2: state.r2Hits, miss: state.misses,
      }));

    state.head = await lookupHead(env, url.host);
    const key = pageKey(req, url, state.head, env);
    if (key) {
      const cached = await readPage(env, key);
      if (cached) {
        cached.headers.set('x-spike', `page-hit v${state.head!.version} db=${state.queries}`);
        log('page-hit', cached.status);
        return cached;
      }
    }

    let res: Response = await app.fetch(req, env, ctx);
    if (key) res = storePage(env, ctx, key, res);
    res = new Response(res.body, res);
    res.headers.set('x-spike', `rendered v${state.head?.version ?? '-'}`);
    if (!res.body) {
      log('rendered', res.status);
      return res;
    }
    const { status } = res;
    // Streams keep working after the headers go out, so log at the end.
    const done = new TransformStream({ flush: () => log('rendered', status) });
    return new Response(res.body.pipeThrough(done), res);
  },
};
