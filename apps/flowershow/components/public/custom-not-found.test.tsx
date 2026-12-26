import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteLookupResult } from '@/server/api/types';

const getBlob = vi.fn();
vi.mock('@/trpc/server', () => ({
  api: { site: { getBlob: { query: (input: unknown) => getBlob(input) } } },
}));
vi.mock('@/lib/render-page-content', () => ({ renderPageContent: vi.fn() }));
vi.mock('@/env.mjs', () => ({ env: {} }));

import { CustomNotFound } from './custom-not-found';
import { DefaultNotFound } from './default-not-found';

const site = { id: 'site-1' } as SiteLookupResult;
const render = async (s: SiteLookupResult | null) =>
  (await CustomNotFound({ site: s })).type;

describe('CustomNotFound falls back to the default page', () => {
  beforeEach(() => getBlob.mockReset());

  it('without a site, and looks nothing up', async () => {
    expect(await render(null)).toBe(DefaultNotFound);
    expect(getBlob).not.toHaveBeenCalled();
  });

  it('when the site has no 404 page', async () => {
    getBlob.mockRejectedValue(new Error('NOT_FOUND'));
    expect(await render(site)).toBe(DefaultNotFound);
    expect(getBlob).toHaveBeenCalledWith({ siteId: 'site-1', slug: '/404' });
  });

  it('when /404 is some other file', async () => {
    getBlob.mockResolvedValue({ path: '404/README.md', metadata: {} });
    expect(await render(site)).toBe(DefaultNotFound);
  });

  it('when 404.md is publish: false', async () => {
    getBlob.mockResolvedValue({
      path: '404.md',
      metadata: { publish: false },
    });
    expect(await render(site)).toBe(DefaultNotFound);
  });
});
