// Spike (flwrprd-8ks): Worker entry. Resolves the site once, serves cached
// pages, and otherwise hands over to the Next.js app built by OpenNext.
// @ts-ignore built by `opennextjs-cloudflare build`
import app from '../.open-next/worker.js';
import { pageKey, readPage, storePage } from './page-cache';
import { openPool } from './pg';
import type { RequestState, SiteHead, SpikeEnv } from './types';

const SITE_DOMAIN = 'sites.flowershow-spike.example';

async function lookupHead(
  req: RequestState,
  host: string,
): Promise<SiteHead | null> {
  const sub = host.endsWith(`.${SITE_DOMAIN}`)
    ? host.slice(0, -(SITE_DOMAIN.length + 1))
    : null;
  const { rows } = await req.pool.query(
    `SELECT s.id, s.content_version, s.subdomain, s.custom_domain, s.project_name,
            s.privacy_mode, s.token_version, u.username, s.user_id,
            s.is_temporary, s.expires_at
     FROM "Site" s JOIN "User" u ON u.id = s.user_id
     WHERE ${sub ? 's.subdomain' : 's.custom_domain'} = $1`,
    [sub ?? host],
  );
  const r = rows[0];
  if (!r) return null;
  if (r.is_temporary && r.expires_at && r.expires_at <= new Date()) return null;
  return {
    id: r.id,
    version: r.content_version,
    subdomain: r.subdomain,
    customDomain: r.custom_domain,
    projectName: r.project_name,
    privacyMode: r.privacy_mode,
    tokenVersion: r.token_version,
    username: r.username,
    anonymous: r.user_id === 'anon000000000000000000000000',
  };
}

export default {
  async fetch(
    req: Request,
    baseEnv: SpikeEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(req.url);
    const state = {
      head: null,
      versions: new Map(),
      connections: 0,
      queries: 0,
      rows: 0,
      memHits: 0,
      r2Hits: 0,
      misses: 0,
    } as unknown as RequestState;
    state.pool = openPool(baseEnv, state);
    const env: SpikeEnv = { ...baseEnv, REQ: state };
    const started = Date.now();

    // Work the app leaves running after the response may still need the pool.
    const background: Promise<unknown>[] = [];
    const appCtx = {
      waitUntil(p: Promise<unknown>) {
        background.push(p);
        ctx.waitUntil(p);
      },
      passThroughOnException: () => ctx.passThroughOnException(),
    } as ExecutionContext;
    const finish = (outcome: string, status: number) => {
      console.log(
        JSON.stringify({
          spike: outcome,
          status,
          path: url.pathname,
          ms: Date.now() - started,
          version: state.head?.version,
          queries: state.queries,
          rows: state.rows,
          connections: state.connections,
          mem: state.memHits,
          r2: state.r2Hits,
          miss: state.misses,
        }),
      );
      ctx.waitUntil(
        (async () => {
          for (let n = -1; n !== background.length; ) {
            n = background.length;
            await Promise.allSettled(background);
          }
          await state.pool.end();
        })(),
      );
    };
    const summary = (outcome: string) =>
      `${outcome} v${state.head?.version ?? '-'} db=${state.queries} rows=${state.rows} conns=${state.connections} ms=${Date.now() - started}`;

    try {
      state.head = await lookupHead(state, url.host);
      const key = pageKey(req, url, state.head, env);
      if (key) {
        const cached = await readPage(env, key);
        if (cached) {
          cached.headers.set('x-spike', summary('page-hit'));
          finish('page-hit', cached.status);
          return cached;
        }
      }

      let res: Response = await app.fetch(req, env, appCtx);
      if (key) res = storePage(env, ctx, key, res);
      // Final counts are only known once the page has streamed, so the measuring
      // script asks for the whole page to be held back until then.
      if (res.body && req.headers.has('x-spike-measure')) {
        res = new Response(await res.arrayBuffer(), res);
        res.headers.set('x-spike', summary('rendered'));
        finish('rendered', res.status);
        return res;
      }
      res = new Response(res.body, res);
      res.headers.set('x-spike', `rendered v${state.head?.version ?? '-'}`);
      const { status } = res;
      if (!res.body) {
        finish('rendered', status);
        return res;
      }
      // Streams keep working after the headers go out, so finish at the end.
      const done = new TransformStream({
        flush: () => finish('rendered', status),
      });
      return new Response(res.body.pipeThrough(done), res);
    } catch (e) {
      finish('error', 500);
      throw e;
    }
  },
};
