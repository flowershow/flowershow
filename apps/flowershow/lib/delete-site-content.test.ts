import { beforeEach, expect, it, vi } from 'vitest';

const { env, findFirst } = vi.hoisted(() => ({
  env: { NEXT_PUBLIC_VERCEL_ENV: 'production' },
  findFirst: vi.fn(),
}));
vi.mock('@/env.mjs', () => ({ env }));
vi.mock('@/server/db', () => ({
  default: {
    $transaction: (fn: (tx: unknown) => unknown) =>
      fn({ $executeRaw: vi.fn(), site: { findFirst } }),
  },
}));
vi.mock('@/lib/content-store', () => ({ deleteProject: vi.fn() }));
vi.mock('@/lib/typesense', () => ({ deleteSiteCollection: vi.fn() }));
vi.mock('@/lib/domains', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/domains')>()),
  removeDomainAndVariantFromVercelProject: vi.fn(),
}));

import { finishSiteDeletion } from './delete-site-content';
import { removeDomainAndVariantFromVercelProject } from './domains';

const remove = vi.mocked(removeDomainAndVariantFromVercelProject);
const posthog = { captureException: vi.fn() };
const finish = (customDomain: string | null = 'example.com') =>
  finishSiteDeletion({ id: 's1', customDomain }, posthog);

beforeEach(() => {
  vi.clearAllMocks();
  env.NEXT_PUBLIC_VERCEL_ENV = 'production';
  findFirst.mockResolvedValue(null);
  remove.mockResolvedValue([] as never);
});

it('releases the domain of a deleted site', async () => {
  await finish();
  expect(remove).toHaveBeenCalledWith('example.com');
  expect(posthog.captureException).not.toHaveBeenCalled();
});

it('leaves a domain that another site holds, as www or bare', async () => {
  findFirst.mockResolvedValue({ id: 'other' });
  await finish();
  expect(remove).not.toHaveBeenCalled();
  const where = JSON.stringify(findFirst.mock.calls[0]![0].where);
  expect(where).toContain('"example.com"');
  expect(where).toContain('"www.example.com"');
});

it('reports a failure with the site id instead of throwing', async () => {
  remove.mockRejectedValue(new Error('vercel down'));
  await finish();
  expect(posthog.captureException).toHaveBeenCalledWith(
    expect.any(Error),
    'system',
    expect.objectContaining({ siteId: 's1', customDomain: 'example.com' }),
  );
});

it('does nothing on Vercel without a domain or outside production', async () => {
  await finish(null);
  env.NEXT_PUBLIC_VERCEL_ENV = 'preview';
  await finish();
  expect(remove).not.toHaveBeenCalled();
});
