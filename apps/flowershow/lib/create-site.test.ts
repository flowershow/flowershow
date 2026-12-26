// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/new-account', () => ({ startedPublishing: vi.fn() }));
vi.mock('@/lib/site-create-limit', () => ({ siteCreateAllowed: vi.fn() }));
vi.mock('@/lib/site-plans', () => ({ reconcileAfterSiteChange: vi.fn() }));
vi.mock('@/lib/typesense', () => ({ createSiteCollection: vi.fn() }));
vi.mock('@/server/db', () => ({
  default: { site: { findFirst: vi.fn(), create: vi.fn() } },
}));

import { sendEmail } from '@/lib/email';
import { startedPublishing } from '@/lib/new-account';
import { siteCreateAllowed } from '@/lib/site-create-limit';
import { reconcileAfterSiteChange } from '@/lib/site-plans';
import { createSiteCollection } from '@/lib/typesense';
import prisma from '@/server/db';
import { createUserSite } from './create-site';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const owner = { id: 'u1', username: 'al', email: 'a@x.org', name: 'Al B' };

beforeEach(() => {
  vi.resetAllMocks();
  m(siteCreateAllowed).mockResolvedValue(true);
  m(prisma.site.findFirst).mockResolvedValue(null);
  m(prisma.site.create).mockResolvedValue({
    id: 's1',
    subdomain: 'notes-al',
    customDomain: null,
    customDomainLiveAt: null,
  });
});

it('creates the site connected to GitHub and finishes its setup', async () => {
  const github = {
    ghRepository: 'a/b',
    ghBranch: 'main',
    rootDir: null,
    installationRepositoryId: 'row',
  };
  expect((await createUserSite(owner, 'notes', github))?.id).toBe('s1');
  expect(m(prisma.site.create).mock.calls[0]![0].data).toMatchObject({
    projectName: 'notes',
    userId: 'u1',
    ...github,
  });
  expect(createSiteCollection).toHaveBeenCalledWith('s1');
  expect(reconcileAfterSiteChange).toHaveBeenCalledWith('u1', 's1');
  expect(startedPublishing).toHaveBeenCalledWith('u1');
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

it('creates nothing over the limit', async () => {
  m(siteCreateAllowed).mockResolvedValue(false);
  expect(await createUserSite(owner, 'notes')).toBeNull();
  expect(prisma.site.create).not.toHaveBeenCalled();
  expect(startedPublishing).not.toHaveBeenCalled();
});
