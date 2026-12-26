// Whole pages of public sites, keyed by the site's content version.
import { readEntry, today, writeEntry } from './entry-store';
import type { SiteHead, SpikeEnv } from './types';

type Entry = { status: number; headers: [string, string][]; body: string };

/** The cache key, or null when this request must be rendered. */
export function pageKey(
  req: Request,
  url: URL,
  head: SiteHead | null,
  env: SpikeEnv,
): string | null {
  if (!head || head.privacyMode !== 'PUBLIC' || head.anonymous) return null;
  if (req.method !== 'GET') return null;
  // Client-side navigations ask for a different representation of the page.
  if (req.headers.has('rsc') || req.headers.has('next-action')) return null;
  // Signed-in owners and members can see more.
  if (/session|site[_-]access|owner/i.test(req.headers.get('cookie') ?? '')) return null;
  if (/^\/(api|_next|_static|relay-|_og|_login)/.test(url.pathname)) return null;
  // `page` is the only query parameter pages read; others are rendered.
  const params = [...url.searchParams.keys()];
  if (params.some((p) => p !== 'page')) return null;
  return `page/${env.CF_VERSION_METADATA.id}/${head.id}/${head.version}/${today()}/${url.host}${url.pathname}${url.search}`;
}

export async function readPage(env: SpikeEnv, key: string) {
  const text = await readEntry(env, key);
  if (text === null) return null;
  const e = JSON.parse(text) as Entry;
  return new Response(e.status === 304 ? null : e.body, {
    status: e.status,
    headers: e.headers,
  });
}

/** Stores the page once fully rendered; passes the response through. */
export function storePage(
  env: SpikeEnv,
  ctx: ExecutionContext,
  key: string,
  res: Response,
): Response {
  const type = res.headers.get('content-type') ?? '';
  const ok = res.status === 200 && /text\/|xml|json/.test(type);
  const missing = res.status === 404 && type.includes('text/html');
  if ((!ok && !missing) || !res.body || res.headers.has('set-cookie')) return res;
  const [a, b] = res.body.tee();
  ctx.waitUntil(
    new Response(b).text().then((body) => {
      const headers = [...res.headers].filter(([k]) => k !== 'x-spike');
      const value = JSON.stringify({ status: res.status, headers, body } satisfies Entry);
      // 404s stay in memory: scanners would fill the bucket with junk.
      writeEntry(env, ctx, key, value, { persist: ok });
    }),
  );
  return new Response(a, res);
}
