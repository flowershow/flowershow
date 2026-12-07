import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));
vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/server/db', () => ({ db: {}, default: {} }));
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

const findUnique = vi.fn();
function caller() {
  return appRouter.createCaller({
    db: { site: { findUnique } } as any,
    session: null,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

const site = (privacyMode: string) => ({
  id: 'site-1',
  customDomain: null,
  subdomain: 'notes',
  privacyMode,
  configJson: { title: 'Garden', logo: 'logo.png', favicon: 'fav.png' },
});

beforeEach(() => {
  vi.clearAllMocks();
  (fetchFile as ReturnType<typeof vi.fn>).mockResolvedValue(
    JSON.stringify({ logo: 'file-logo.png' }),
  );
});

describe('getSiteBranding', () => {
  it('returns title only for a restricted site, without reading storage', async () => {
    findUnique.mockResolvedValue(site('PASSWORD'));
    const res = await caller().site.getSiteBranding({ siteId: 'site-1' });
    expect(res).toEqual({ title: 'Garden', logo: null, favicon: null });
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('returns logo and favicon for a public site', async () => {
    findUnique.mockResolvedValue(site('PUBLIC'));
    const res = await caller().site.getSiteBranding({ siteId: 'site-1' });
    expect(res?.title).toBe('Garden');
    expect(res?.logo).toBeTruthy();
    expect(res?.favicon).toBeTruthy();
    expect(fetchFile).toHaveBeenCalled();
  });
});
