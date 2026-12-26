import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({
  env: {
    ANONYMOUS_JWT_SECRET: 'test-secret',
    NEXT_PUBLIC_HOME_DOMAIN: 'flowershow.app',
    NEXT_PUBLIC_SITE_DOMAIN: 'flowershow.me',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    ANON_PUBLISH_DISABLED: undefined as string | undefined,
  },
}));
vi.mock('@/env.mjs', () => mockEnv);
vi.mock('@/server/db', () => {
  const site = { create: vi.fn(), count: vi.fn() };
  const tx = { site, $executeRaw: vi.fn() };
  return {
    default: {
      site,
      publish: { create: vi.fn(async () => ({ id: 'pub-1' })) },
      publishFile: { create: vi.fn() },
      $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    },
  };
});
vi.mock('@/lib/typesense', () => ({ createSiteCollection: vi.fn() }));
vi.mock('@/lib/cloudflare-worker', () => ({
  startPublishFinalizerWorkflow: vi.fn(),
}));
vi.mock('@/lib/content-store', () => ({
  generatePresignedUploadUrl: vi.fn(async (key: string) => `https://r2/${key}`),
  getContentType: () => 'text/markdown',
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));

import { hashIp } from '@/lib/anon-rate-limit';
import { verifyOwnershipToken } from '@/lib/anonymous-user';
import prisma from '@/server/db';
import { POST } from './route';

const create = prisma.site.create as ReturnType<typeof vi.fn>;
const count = prisma.site.count as ReturnType<typeof vi.fn>;
const browserId = '3b241101-e2bb-4255-8caf-4136c566a962';

const publish = (
  files = [{ fileName: 'README.md', fileSize: 4, sha: 'abc' }],
) =>
  POST(
    new NextRequest('http://localhost/api/sites/publish-anon', {
      method: 'POST',
      body: JSON.stringify({ files, anonymousUserId: browserId }),
      headers: { 'x-forwarded-for': '9.9.9.9' },
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.env.ANON_PUBLISH_DISABLED = undefined;
  count.mockResolvedValue(0);
  create.mockImplementation(async ({ data }) => ({ id: 'site-1', ...data }));
});

describe('POST /api/sites/publish-anon', () => {
  it('creates a temporary site owned by the browser, which can claim it', async () => {
    const res = await publish();
    expect(res.status).toBe(200);
    const body = await res.json();
    const data = create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({
      isTemporary: true,
      anonymousOwnerId: browserId,
      anonCreatorIpHash: hashIp('9.9.9.9'),
    });
    expect(body.liveUrl).toBe(`https://${data.subdomain}.flowershow.me`);
    expect(body.files).toEqual([
      {
        fileName: 'README.md',
        uploadUrl: 'https://r2/site-1/main/raw/README.md',
      },
    ]);
    expect(verifyOwnershipToken(body.ownershipToken)).toBeTruthy();
  });

  it('refuses over the network limit, creating nothing', async () => {
    count.mockResolvedValue(10);
    const res = await publish();
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/Too many sites/);
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses when anonymous publishing is switched off', async () => {
    mockEnv.env.ANON_PUBLISH_DISABLED = 'true';
    expect((await publish()).status).toBe(503);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not count a request it rejects', async () => {
    const res = await publish([{ fileName: 'a.png', fileSize: 4, sha: 'x' }]);
    expect(res.status).toBe(400);
    expect(count).not.toHaveBeenCalled();
  });
});
