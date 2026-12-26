import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Publishes and claims through the real routes against a small site table.
const db = vi.hoisted(() => ({ sites: [] as Record<string, any>[] }));

vi.mock('@/env.mjs', () => ({
  env: {
    ANONYMOUS_JWT_SECRET: 'test-secret',
    NEXT_PUBLIC_HOME_DOMAIN: 'flowershow.app',
    NEXT_PUBLIC_SITE_DOMAIN: 'flowershow.me',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
  },
}));
vi.mock('next-auth', () => ({
  getServerSession: vi.fn(async () => ({ user: { id: 'account-b' } })),
}));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
vi.mock('@/server/db', () => {
  const site = {
    count: vi.fn(async () => 0),
    create: vi.fn(async ({ data }) => {
      const row = { id: `site-${db.sites.length + 1}`, ...data };
      db.sites.push(row);
      return row;
    }),
    findUnique: vi.fn(
      async ({ where }) => db.sites.find((s) => s.id === where.id) ?? null,
    ),
    updateMany: vi.fn(async ({ where, data }) => {
      const rows = db.sites.filter(
        (s) =>
          s.id === where.id &&
          s.userId === where.userId &&
          s.anonymousOwnerId === where.anonymousOwnerId,
      );
      for (const row of rows) Object.assign(row, data);
      return { count: rows.length };
    }),
  };
  return {
    default: {
      site,
      publish: { create: vi.fn(async () => ({ id: 'pub-1' })) },
      publishFile: { create: vi.fn() },
      $transaction: vi.fn((fn: (t: unknown) => unknown) =>
        fn({ site, $executeRaw: vi.fn() }),
      ),
    },
  };
});
vi.mock('@/lib/new-account', () => ({ startedPublishing: vi.fn() }));
vi.mock('@/lib/site-plans', () => ({ reconcileAfterSiteChange: vi.fn() }));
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

import {
  ANONYMOUS_USER_ID,
  generateOwnershipToken,
} from '@/lib/anonymous-user';
import { POST as claimRoute } from '../claim/route';
import { POST as publishRoute } from './route';

const publish = async ({
  anonymousUserId,
  token,
}: {
  anonymousUserId?: string;
  token?: string;
} = {}) => {
  const res = await publishRoute(
    new NextRequest('http://localhost/api/sites/publish-anon', {
      method: 'POST',
      body: JSON.stringify({
        files: [{ fileName: 'index.md', fileSize: 1, sha: 'x' }],
        anonymousUserId,
      }),
      headers: token ? { cookie: `flowershow_anon_token=${token}` } : {},
    }),
  );
  expect(res.status).toBe(200);
  return res.json();
};
const claim = async (siteId: string, ownershipToken: string) =>
  (
    await claimRoute(
      new NextRequest('http://localhost/api/sites/claim', {
        method: 'POST',
        body: JSON.stringify({ siteId, ownershipToken }),
        headers: {
          origin: 'http://localhost',
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
        },
      }),
    )
  ).status;

const browserId = '3b241101-e2bb-4255-8caf-4136c566a962';
const sign = (
  payload: Record<string, unknown>,
  options: jwt.SignOptions = {},
  secret = 'test-secret',
) =>
  jwt.sign(
    { anonymousUserId: browserId, type: 'anonymous_ownership', ...payload },
    secret,
    options,
  );
// Tokens had no version before the server assigned the ID.
const earlierToken = sign({}, { expiresIn: '30d' });

describe('sites published from a browser', () => {
  beforeEach(() => {
    db.sites.length = 0;
  });

  it('are all covered by one token', async () => {
    const first = await publish();
    const second = await publish({ token: first.ownershipToken });
    expect(second.anonymousUserId).toBe(first.anonymousUserId);
    expect(await claim(first.siteId, second.ownershipToken)).toBe(200);
    expect(await claim(second.siteId, second.ownershipToken)).toBe(200);
    expect(db.sites.map((s) => s.userId)).toEqual(['account-b', 'account-b']);
  });

  it('stay claimable from a browser with an earlier token', async () => {
    db.sites.push({
      id: 'earlier',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: browserId,
      isTemporary: true,
    });
    const next = await publish({ token: earlierToken });
    expect(next.anonymousUserId).not.toBe(browserId);
    const last = await publish({ token: next.ownershipToken });
    expect(last.anonymousUserId).toBe(next.anonymousUserId);
    for (const { id } of [...db.sites]) {
      expect(await claim(id, last.ownershipToken)).toBe(200);
    }
  });

  it('stay claimable with the earlier token itself', async () => {
    db.sites.push({
      id: 'earlier',
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: browserId,
      isTemporary: true,
    });
    expect(await claim('earlier', earlierToken)).toBe(200);
  });

  it.each([
    ['no token', {}],
    ['only an ID', { anonymousUserId: browserId }],
    ['an unreadable token', { token: 'x' }],
    ['an expired token', { token: sign({}, { expiresIn: -10 }) }],
    ['a token of another type', { token: sign({ type: 'site_claim' }) }],
    ['a token signed elsewhere', { token: sign({}, {}, 'other-secret') }],
  ])('get a new ID with %s', async (_name, browser) => {
    const token = generateOwnershipToken({ anonymousUserId: browserId });
    const site = await publish({ token });
    expect(site.anonymousUserId).toBe(browserId);
    const other = await publish(browser);
    expect(other.anonymousUserId).not.toBe(browserId);
    expect(await claim(site.siteId, other.ownershipToken)).toBe(403);
    expect(await claim(other.siteId, token)).toBe(403);
  });
});
