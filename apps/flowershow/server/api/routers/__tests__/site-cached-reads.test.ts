// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, siteVersion } = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  siteVersion: { findUnique: vi.fn() },
}));
// A cache that stores, unlike the pass-through in the other router tests.
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, parts: string[]) => async () => {
    const key = JSON.stringify(parts);
    if (!store.has(key)) store.set(key, await fn());
    return store.get(key);
  },
  revalidateTag: vi.fn(),
}));
vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/server/db', () => ({ db: {}, default: { siteVersion } }));
vi.mock('@/lib/stripe', () => ({ stripe: {} }));
vi.mock('@/lib/typesense', () => ({
  createSiteCollection: vi.fn(),
  deleteSiteCollection: vi.fn(),
}));
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/restricted-site-markers', () => ({
  setSiteRestricted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/server-posthog', () => {
  const client = { capture: vi.fn(), shutdown: vi.fn() };
  return { default: () => client, __esModule: true };
});
vi.mock('@/lib/content-store', () => ({
  deleteProject: vi.fn(),
  fetchFile: vi.fn(),
  generatePresignedUploadUrl: vi.fn(),
}));

import { fetchFile } from '@/lib/content-store';
import { appRouter } from '@/server/api/root';

const db = {
  site: { findUnique: vi.fn() },
  blob: { findMany: vi.fn() },
  link: { findMany: vi.fn() },
};
const file = fetchFile as ReturnType<typeof vi.fn>;

function caller() {
  return appRouter.createCaller({
    db: db as any,
    session: null,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

const site = (over: Record<string, unknown> = {}) => ({
  id: 'site-1',
  userId: 'owner',
  tokenVersion: 0,
  customDomain: null,
  subdomain: 'notes',
  projectName: 'notes',
  user: { username: 'ann' },
  privacyMode: 'PUBLIC',
  configJson: { title: 'Garden' },
  ...over,
});
const input = { siteId: 'site-1' };

beforeEach(() => {
  vi.resetAllMocks();
  store.clear();
  siteVersion.findUnique.mockResolvedValue({ version: 'v1' });
  db.site.findUnique.mockResolvedValue(site());
  file.mockResolvedValue(JSON.stringify({ logo: 'logo.png' }));
});

describe('cached site reads', () => {
  it('read storage once while the site is unchanged, again after a change', async () => {
    await caller().site.getConfig(input);
    await caller().site.getConfig(input);
    expect(file).toHaveBeenCalledTimes(1);

    siteVersion.findUnique.mockResolvedValue({ version: 'v2' });
    file.mockResolvedValue(JSON.stringify({ title: 'New' }));
    expect((await caller().site.getConfig(input))?.title).toBe('New');
  });

  it('do not reuse a result made for another address of the site', async () => {
    const before = await caller().site.getConfig(input);
    db.site.findUnique.mockResolvedValue(
      site({ customDomain: 'www.example.com' }),
    );
    const after = await caller().site.getConfig(input);
    expect(JSON.stringify(before)).not.toContain('www.example.com');
    expect(JSON.stringify(after)).toContain('www.example.com');
  });

  it('check access before using a stored copy', async () => {
    file.mockResolvedValue('<p>footer</p>');
    const read = () =>
      caller().site.getSiteChromeFile({ ...input, path: '_footer.html' });
    expect(await read()).toBe('<p>footer</p>');
    db.site.findUnique.mockResolvedValue(site({ privacyMode: 'MEMBERS' }));
    await expect(read()).rejects.toThrow();
  });

  it.each(['getConfig', 'getSiteBranding'] as const)(
    '%s falls back on a storage error, and does not store the fallback',
    async (name) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      file.mockRejectedValue(new Error('storage down'));
      expect((await caller().site[name](input))?.title).toBe('Garden');
      file.mockResolvedValue(JSON.stringify({ title: 'From file' }));
      expect((await caller().site[name](input))?.title).toBe('From file');
    },
  );

  it('footer: shows none on a storage error, and does not store that', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const read = () =>
      caller().site.getSiteChromeFile({ ...input, path: '_footer.html' });
    file.mockRejectedValue(new Error('storage down'));
    expect(await read()).toBeNull();
    file.mockResolvedValue('<p>footer</p>');
    expect(await read()).toBe('<p>footer</p>');
  });

  it('filter every query by the site in their key', async () => {
    db.link.findMany.mockResolvedValue([]);
    db.blob.findMany.mockResolvedValue([]);
    await caller().site.getBacklinks({ ...input, blobId: 'blob-1' });
    await caller().site.getGraphData({ ...input, blobId: 'blob-1' });
    const queries = [
      ...db.link.findMany.mock.calls,
      ...db.blob.findMany.mock.calls,
    ];
    expect(queries.length).toBeGreaterThan(3);
    for (const [query] of queries) expect(query.where.siteId).toBe('site-1');
  });
});
