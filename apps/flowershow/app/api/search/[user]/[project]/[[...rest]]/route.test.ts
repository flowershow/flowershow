// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Who is reading the site: no one unless a test says otherwise.
vi.mock('@/lib/site-viewer', () => ({ getSiteViewer: vi.fn() }));

vi.mock('@/server/db', () => ({
  default: { site: { findFirst: vi.fn() } },
}));

vi.mock('@/lib/site-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/site-access')>()),
  hasSiteAccess: vi.fn(),
}));

vi.mock('@/lib/typesense', () => ({
  typesenseSearch: { multiSearch: { perform: vi.fn() } },
}));

vi.mock('@/lib/search-proxy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/search-proxy')>();
  return { ...actual, buildMultiSearch: vi.fn(actual.buildMultiSearch) };
});

import { buildMultiSearch } from '@/lib/search-proxy';
import { hasSiteAccess } from '@/lib/site-access';
import { typesenseSearch } from '@/lib/typesense';
import {
  refusedOnMembers,
  visitorCookie,
} from '@/__tests__/helpers/site-identities';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';
import { GET, POST } from './route';

const findFirst = prisma.site.findFirst as ReturnType<typeof vi.fn>;
const access = hasSiteAccess as ReturnType<typeof vi.fn>;
const perform = typesenseSearch.multiSearch.perform as ReturnType<typeof vi.fn>;
const build = buildMultiSearch as ReturnType<typeof vi.fn>;

const site = {
  id: 'site-1',
  privacyMode: 'PASSWORD',
  tokenVersion: 1,
  userId: 'u1',
};
const body = { searches: [{ q: 'hello', page: 1, per_page: 5 }] };

function req(payload: unknown = body, cookie = 'a=b') {
  return new NextRequest(
    'http://localhost/api/search/alice/blog/multi_search?x-typesense-api-key=evil',
    {
      method: 'POST',
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
      headers: { cookie, 'x-typesense-api-key': 'evil' },
    },
  );
}

function params(rest: string[] = ['multi_search']) {
  return { params: Promise.resolve({ user: 'alice', project: 'blog', rest }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSiteViewer).mockResolvedValue(null);
  findFirst.mockResolvedValue(site);
  access.mockResolvedValue(true);
  perform.mockResolvedValue({ results: [{ hits: [] }] });
});

describe('POST /api/search/[user]/[project]/multi_search', () => {
  it('401 without access and never calls Typesense or the builder', async () => {
    access.mockResolvedValue(false);
    const request = req();
    const jsonSpy = vi.spyOn(request, 'json');
    const res = await POST(request, params());
    expect(res.status).toBe(401);
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ error: 'unauthorized' });
    expect(perform).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });

  it('leaves out .env files', async () => {
    const hit = (path: string) => ({ document: { path } });
    perform.mockResolvedValue({
      results: [{ found: 2, hits: [hit('a.md'), hit('app/.env.md')] }],
    });
    const res = await POST(req(), params());
    expect((await res.json()).results[0].hits).toEqual([hit('a.md')]);
  });

  it('checks access before building the request', async () => {
    const order: string[] = [];
    access.mockImplementation(async () => {
      order.push('access');
      return true;
    });
    build.mockImplementationOnce(() => {
      order.push('build');
      return { searches: [] };
    });
    await POST(req(), params());
    expect(order).toEqual(['access', 'build']);
    expect(access).toHaveBeenCalledWith(site, 'site-1', {
      session: null,
      headers: expect.any(Headers),
    });
  });

  it('forwards only the built request, with no query string or headers', async () => {
    const payload = {
      searches: [{ q: 'hi', collection: 'other', filter_by: 'x' }],
    };
    await POST(req(payload), params());
    expect(perform).toHaveBeenCalledTimes(1);
    const [arg, common] = perform.mock.calls[0]!;
    const { buildMultiSearch: realBuild } =
      await vi.importActual<typeof import('@/lib/search-proxy')>(
        '@/lib/search-proxy',
      );
    expect(arg).toEqual(realBuild('site-1', payload));
    expect(arg.searches).toHaveLength(1);
    expect(arg.searches[0].collection).toBe('site-1');
    expect(arg.searches[0].q).toBe('hi');
    expect(JSON.stringify(arg)).not.toContain('filter_by');
    expect(common).toEqual({});
    expect(perform.mock.calls[0]).toHaveLength(2);
  });

  it('404 for an unknown site', async () => {
    findFirst.mockResolvedValue(null);
    const res = await POST(req(), params());
    expect(res.status).toBe(404);
    expect(perform).not.toHaveBeenCalled();
  });

  it('404 for a path other than multi_search', async () => {
    const res = await POST(req(), params(['collections']));
    expect(res.status).toBe(404);
    expect(perform).not.toHaveBeenCalled();
  });

  it('400 for a body with no searches', async () => {
    const res = await POST(req({}), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('bad_request');
    expect(typeof body.error_description).toBe('string');
    expect(perform).not.toHaveBeenCalled();
  });

  it('400 for invalid JSON', async () => {
    const res = await POST(req('{nope'), params());
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('bad_request');
    expect(typeof body.error_description).toBe('string');
    expect(perform).not.toHaveBeenCalled();
  });

  it('passes the Typesense response through with no-store', async () => {
    const result = {
      results: [{ hits: [{ document: { title: 'T' } }], found: 1 }],
    };
    perform.mockResolvedValue(result);
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.json()).toEqual(result);
  });

  it('502 with no-store when Typesense fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    perform.mockRejectedValue(new Error('down'));
    const res = await POST(req(), params());
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ error: 'upstream_error' });
    expect(spy).toHaveBeenCalledWith(
      'search proxy upstream error',
      expect.objectContaining({ siteId: 'site-1' }),
    );
    spy.mockRestore();
  });

  it('GET returns 405', async () => {
    const res = await GET();
    expect(res.status).toBe(405);
    expect(perform).not.toHaveBeenCalled();
  });
});

describe('POST multi_search — MEMBERS (real hasSiteAccess)', () => {
  const viewer = vi.mocked(getSiteViewer);

  beforeEach(async () => {
    const actual =
      await vi.importActual<typeof import('@/lib/site-access')>(
        '@/lib/site-access',
      );
    access.mockImplementation(actual.hasSiteAccess);
    findFirst.mockResolvedValue({ ...site, privacyMode: 'MEMBERS' });
  });

  it('MEMBERS: 401 for anonymous, lapsed, uninvited and visitor-cookie callers; 200 for a viewer', async () => {
    for (const [who, as, cookie] of await refusedOnMembers()) {
      viewer.mockResolvedValue(as);
      const res = await POST(req(body, cookie), params());
      expect([who, res.status]).toEqual([who, 401]);
    }
    expect(perform).not.toHaveBeenCalled();

    viewer.mockResolvedValue({ userId: 'u', role: 'viewer' });
    const res = await POST(req(), params());
    expect(res.status).toBe(200);
    expect(perform).toHaveBeenCalledTimes(1);
  });

  it('the same visitor cookie admits on a PASSWORD site (the cookie is valid)', async () => {
    findFirst.mockResolvedValue(site);
    const res = await POST(req(body, await visitorCookie()), params());
    expect(res.status).toBe(200);
  });
});
