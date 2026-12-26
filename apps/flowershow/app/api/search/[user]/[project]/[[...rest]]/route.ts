import { isEnvFile } from '@flowershow/core';
import { SearchProxyParamsSchema } from '@flowershow/api-contract';
import { NextRequest, NextResponse } from 'next/server';
import { ANONYMOUS_USER_ID } from '@/lib/anonymous-user';
import { buildMultiSearch } from '@/lib/search-proxy';
import { hasSiteAccess, siteAccessSelect } from '@/lib/site-access';
import { typesenseSearch } from '@/lib/typesense';
import prisma from '@/server/db';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'private, no-store' };
const json = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: NO_STORE });

// Same-origin search proxy. Site hosts reach it as POST /_search/multi_search
// (middleware rewrite, after the password gate). The route re-checks access
// itself, then builds the Typesense request from an allowlist; the browser
// never sees a Typesense key and cannot pick the collection.
export async function POST(
  req: NextRequest,
  props: {
    params: Promise<{ user: string; project: string; rest?: string[] }>;
  },
) {
  const params = await props.params;
  const parsed = SearchProxyParamsSchema.safeParse(params);
  if (!parsed.success) return json({ error: 'not_found' }, 404);
  if (params.rest?.join('/') !== 'multi_search') {
    return json({ error: 'not_found' }, 404);
  }

  let user: string;
  let project: string;
  try {
    user = decodeURIComponent(parsed.data.user);
    project = decodeURIComponent(parsed.data.project);
  } catch {
    return json({ error: 'not_found' }, 404);
  }

  // Same three forms as the public site layout: custom domain, anonymous, user.
  const where =
    user === '_domain'
      ? { customDomain: project }
      : user === 'anon'
        ? {
            projectName: project,
            userId: ANONYMOUS_USER_ID,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          }
        : { user: { username: user }, projectName: project };

  const site = await prisma.site.findFirst({
    where,
    select: siteAccessSelect,
  });
  if (!site) return json({ error: 'not_found' }, 404);

  // Access first: a `q: '*'` can page through a whole collection.
  if (
    !(await hasSiteAccess(site, site.id, {
      session: null,
      headers: req.headers,
    }))
  ) {
    return json({ error: 'unauthorized' }, 401);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(
      { error: 'bad_request', error_description: 'Body is not valid JSON' },
      400,
    );
  }
  const built = buildMultiSearch(site.id, body);
  if (!built) {
    return json(
      {
        error: 'bad_request',
        error_description: 'Body needs searches[0].q as a string',
      },
      400,
    );
  }

  // Nothing from the request (query string, headers) reaches Typesense.
  try {
    const result = (await typesenseSearch.multiSearch.perform(built, {})) as {
      results: { hits?: { document: { path?: string } }[] }[];
    };
    const results = result.results.map((r) => ({
      ...r,
      hits: r.hits?.filter((hit) => !isEnvFile(hit.document.path ?? '')),
    }));
    return NextResponse.json({ ...result, results }, { headers: NO_STORE });
  } catch (err) {
    console.error('search proxy upstream error', { siteId: site.id, err });
    return json({ error: 'upstream_error' }, 502);
  }
}

export function GET() {
  return NextResponse.json(
    { error: 'method_not_allowed' },
    { status: 405, headers: { ...NO_STORE, Allow: 'POST' } },
  );
}
