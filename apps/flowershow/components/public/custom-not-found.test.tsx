import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteLookupResult } from '@/server/api/types';

const getBlobByPath = vi.fn();
const getAllBlobPaths = vi.fn();
vi.mock('@/trpc/server', () => ({
  api: {
    site: {
      getBlobByPath: { query: (input: unknown) => getBlobByPath(input) },
      getAllBlobPaths: { query: (input: unknown) => getAllBlobPaths(input) },
    },
  },
}));
vi.mock('@/lib/render-page-content', () => ({ renderPageContent: vi.fn() }));
vi.mock('@/env.mjs', () => ({ env: {} }));

import { CustomNotFound } from './custom-not-found';
import { DefaultNotFound } from './default-not-found';

const site = { id: 'site-1' } as SiteLookupResult;
const render = async (s: SiteLookupResult | null) =>
  (await CustomNotFound({ site: s })).type;

describe('CustomNotFound falls back to the default page', () => {
  beforeEach(() => {
    getBlobByPath.mockReset();
    getAllBlobPaths.mockReset().mockResolvedValue(['404.md']);
  });

  it('without a site, and looks nothing up', async () => {
    expect(await render(null)).toBe(DefaultNotFound);
    expect(getAllBlobPaths).not.toHaveBeenCalled();
  });

  it('when the site has no 404 file', async () => {
    getAllBlobPaths.mockResolvedValue(['404/README.md', 'blog/404.md']);
    expect(await render(site)).toBe(DefaultNotFound);
    expect(getBlobByPath).not.toHaveBeenCalled();
  });

  it('when reading the 404 page fails', async () => {
    getBlobByPath.mockRejectedValue(new Error('boom'));
    expect(await render(site)).toBe(DefaultNotFound);
    expect(getBlobByPath).toHaveBeenCalledWith({
      siteId: 'site-1',
      path: '404.md',
    });
  });

  it('when 404.md is publish: false', async () => {
    getBlobByPath.mockResolvedValue({
      path: '404.md',
      metadata: { publish: false },
    });
    expect(await render(site)).toBe(DefaultNotFound);
  });
});
