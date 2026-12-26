// @vitest-environment node
import { SiteDomainSchema } from '@flowershow/api-contract';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app' },
}));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }));
vi.mock('@/lib/cli-auth', () => ({
  checkCliVersion: vi.fn(() => null),
  getClientInfo: vi.fn(() => ({ client_type: 'cli', client_version: '1' })),
  validateAccessToken: vi.fn(),
}));
vi.mock('@/lib/custom-domain', () => ({
  describeSiteDomain: vi.fn(),
  removeCustomDomain: vi.fn(),
  setCustomDomain: vi.fn(),
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));
vi.mock('@/server/db', () => ({ default: { site: { findUnique: vi.fn() } } }));

import { revalidateTag } from 'next/cache';
import { validateAccessToken } from '@/lib/cli-auth';
import {
  describeSiteDomain,
  removeCustomDomain,
  setCustomDomain,
} from '@/lib/custom-domain';
import prisma from '@/server/db';
import { DELETE, GET, PUT } from './route';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const props = { params: Promise.resolve({ siteId: 's1' }) };
const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/sites/id/s1/domain', {
    method,
    ...(body !== undefined && {
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  });
const put = (body: unknown) => PUT(req('PUT', body), props);

const site = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  userId: 'owner',
  plan: 'PREMIUM',
  planSource: 'SITE',
  subdomain: 'docs',
  customDomain: null,
  customDomainLiveAt: null,
  previewPrNumber: null,
  members: [
    { userId: 'admin', role: 'ADMIN' },
    { userId: 'editor', role: 'EDITOR' },
    { userId: 'viewer', role: 'VIEWER' },
  ],
  ...over,
});
const STATUS = {
  siteId: 's1',
  domain: 'example.com',
  status: 'pending_dns',
  message: 'x',
  verified: true,
  dnsConfigured: false,
  live: false,
  url: 'https://docs.flowershow.me',
  records: [],
};
const as = (userId: string | null) =>
  m(validateAccessToken).mockResolvedValue(userId && { userId });

beforeEach(() => {
  vi.clearAllMocks();
  as('owner');
  m(prisma.site.findUnique).mockResolvedValue(site());
  m(describeSiteDomain).mockResolvedValue(STATUS);
  m(setCustomDomain).mockResolvedValue({ ok: true });
});

const calls = {
  GET: () => GET(req('GET'), props),
  PUT: () => put({ domain: 'example.com' }),
  DELETE: () => DELETE(req('DELETE'), props),
};

describe('/api/sites/id/:siteId/domain', () => {
  it.each(Object.entries(calls))(
    '%s returns the domain status',
    async (_, call) => {
      const res = await call();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(SiteDomainSchema.parse(await res.json())).toEqual(STATUS);
    },
  );

  it.each(Object.entries(calls))(
    '%s needs a token and a site',
    async (_, call) => {
      as(null);
      expect((await call()).status).toBe(401);
      as('owner');
      m(prisma.site.findUnique).mockResolvedValue(null);
      expect((await call()).status).toBe(404);
    },
  );

  it.each(Object.entries(calls))(
    '%s refuses a pull request preview',
    async (_, call) => {
      m(prisma.site.findUnique).mockResolvedValue(site({ previewPrNumber: 4 }));
      expect((await call()).status).toBe(404);
      expect(setCustomDomain).not.toHaveBeenCalled();
      expect(removeCustomDomain).not.toHaveBeenCalled();
    },
  );

  it.each(['admin', 'editor'])('%s can read but not change it', async (who) => {
    as(who);
    expect((await calls.GET()).status).toBe(200);
    for (const call of [calls.PUT, calls.DELETE]) {
      const res = await call();
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('forbidden');
    }
    expect(setCustomDomain).not.toHaveBeenCalled();
    expect(removeCustomDomain).not.toHaveBeenCalled();
  });

  it.each(['viewer', 'stranger'])('%s can do nothing', async (who) => {
    as(who);
    for (const call of Object.values(calls)) {
      expect((await call()).status).toBe(403);
    }
    expect(describeSiteDomain).not.toHaveBeenCalled();
  });

  it('clears the site cache after a change', async () => {
    await calls.PUT();
    await calls.DELETE();
    expect(m(revalidateTag).mock.calls).toEqual([['s1'], ['s1']]);
    await calls.GET();
    expect(revalidateTag).toHaveBeenCalledTimes(2);
  });

  it.each([['not json'], [{}], [{ domain: '' }], [{ domain: 5 }]])(
    'rejects the body %j',
    async (body) => {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('invalid_request');
      expect(setCustomDomain).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['invalid_domain', 400],
    ['domain_in_use', 409],
    ['domain_refused', 502],
  ])('maps %s to %i', async (code, status) => {
    m(setCustomDomain).mockResolvedValue({ ok: false, code, message: 'why' });
    const res = await put({ domain: 'example.com' });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: code, message: 'why' });
  });

  it('says where to upgrade when the plan has no custom domain', async () => {
    m(setCustomDomain).mockResolvedValue({
      ok: false,
      code: 'premium_required',
      message: 'Custom domains require a Premium plan',
    });
    const res = await put({ domain: 'example.com' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: 'premium_required',
      upgradeUrl: 'https://cloud.flowershow.app/site/s1/settings#billing',
    });
  });
});
