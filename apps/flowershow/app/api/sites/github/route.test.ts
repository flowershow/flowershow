// @vitest-environment node
import {
  CreateSiteFromGitHubResponseSchema,
  GitHubAccessErrorSchema,
} from '@flowershow/api-contract';
import { Prisma } from '@prisma/client';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/cli-auth', () => ({
  checkCliVersion: vi.fn(() => null),
  getClientInfo: vi.fn(() => ({ client_type: 'cli', client_version: '1' })),
  validateAccessToken: vi.fn(),
}));
vi.mock('@/lib/cloudflare-worker', () => ({
  triggerGitHubSyncWorkflow: vi.fn(),
}));
vi.mock('@/lib/create-site', () => ({ createUserSite: vi.fn() }));
vi.mock('@/lib/github-site-source', async (orig) => ({
  ...(await orig<typeof import('@/lib/github-site-source')>()),
  checkRepoSource: vi.fn(),
  findRepoAccess: vi.fn(),
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));
vi.mock('@/server/db', () => ({
  default: {
    site: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

import { validateAccessToken } from '@/lib/cli-auth';
import { triggerGitHubSyncWorkflow } from '@/lib/cloudflare-worker';
import { createUserSite } from '@/lib/create-site';
import { checkRepoSource, findRepoAccess } from '@/lib/github-site-source';
import prisma from '@/server/db';
import { POST } from './route';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const post = (body: unknown) =>
  POST(
    new NextRequest('http://localhost/api/sites/github', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const stored = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  ghRepository: 'Acme/notes',
  ghBranch: 'main',
  rootDir: null as string | null,
  installationRepositoryId: 'row',
  installationRepository: { repositoryId: BigInt(1) },
  ...over,
});
const code = async (res: Response) => [res.status, (await res.json()).error];

beforeEach(() => {
  vi.resetAllMocks();
  m(validateAccessToken).mockResolvedValue({ userId: 'u1' });
  m(findRepoAccess).mockResolvedValue({
    ok: true,
    rowId: 'row',
    repositoryId: BigInt(1),
    fullName: 'Acme/notes',
    installationDbId: 'inst',
    githubInstallationId: '42',
  });
  m(checkRepoSource).mockResolvedValue({ ok: true, branch: 'main' });
  m(prisma.site.findFirst).mockResolvedValue(null);
  m(prisma.user.findUnique).mockResolvedValue({ id: 'u1', username: 'al' });
  m(createUserSite).mockResolvedValue({ id: 's1' });
  m(prisma.site.findUniqueOrThrow).mockResolvedValue({
    id: 's1',
    projectName: 'notes',
    subdomain: 'notes-al',
    customDomain: null,
    customDomainLiveAt: null,
    plan: 'FREE',
    ghBranch: 'main',
    rootDir: null,
  });
});

describe('POST /api/sites/github', () => {
  it('creates a connected site and starts its first sync', async () => {
    const res = await post({ repository: 'acme/notes', rootDir: '/docs/' });
    expect(res.status).toBe(201);
    const body = CreateSiteFromGitHubResponseSchema.parse(await res.json());
    expect(body).toMatchObject({
      created: true,
      site: { id: 's1', repository: 'Acme/notes', branch: 'main' },
    });
    expect(m(createUserSite).mock.calls[0]!.slice(1)).toEqual([
      'notes',
      {
        ghRepository: 'Acme/notes',
        ghBranch: 'main',
        rootDir: 'docs',
        installationRepositoryId: 'row',
      },
    ]);
    expect(triggerGitHubSyncWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 's1', githubInstallationId: '42' }),
    );
  });

  it('needs a token', async () => {
    m(validateAccessToken).mockResolvedValue(null);
    expect(await code(await post({ repository: 'a/b' }))).toEqual([
      401,
      'unauthorized',
    ]);
    expect(findRepoAccess).not.toHaveBeenCalled();
  });

  it.each([
    ['not json', 'invalid_request'],
    [{}, 'invalid_request'],
    [{ repository: 'nope' }, 'invalid_repository'],
    [{ repository: 'a/b', rootDir: '../x' }, 'invalid_root_dir'],
    [{ repository: 'a/b', name: '!!' }, 'invalid_project_name'],
  ])('rejects %j', async (body, error) => {
    expect(await code(await post(body))).toEqual([400, error]);
    expect(createUserSite).not.toHaveBeenCalled();
  });

  it('returns the install link when GitHub access is missing', async () => {
    m(findRepoAccess).mockResolvedValue({
      ok: false,
      code: 'github_app_not_installed',
      message: 'm',
      installUrl: 'https://x/install',
    });
    const res = await post({ repository: 'a/b' });
    expect(res.status).toBe(409);
    expect(GitHubAccessErrorSchema.parse(await res.json()).installUrl).toBe(
      'https://x/install',
    );
    expect(createUserSite).not.toHaveBeenCalled();
  });

  it.each([
    ['branch_not_found', 400],
    ['root_dir_not_found', 400],
    ['github_unavailable', 502],
  ])('creates nothing on %s', async (error, status) => {
    m(checkRepoSource).mockResolvedValue({
      ok: false,
      code: error,
      message: 'm',
    });
    expect(await code(await post({ repository: 'a/b' }))).toEqual([
      status,
      error,
    ]);
    expect(createUserSite).not.toHaveBeenCalled();
  });

  it('is rate limited', async () => {
    m(createUserSite).mockResolvedValue(null);
    expect(await code(await post({ repository: 'a/b' }))).toEqual([
      429,
      'rate_limited',
    ]);
  });

  it('says the site exists when only the sync failed', async () => {
    m(triggerGitHubSyncWorkflow).mockRejectedValue(new Error('down'));
    expect(await code(await post({ repository: 'a/b' }))).toEqual([
      502,
      'sync_failed',
    ]);
  });

  describe('when the name is taken', () => {
    it('syncs the same site again', async () => {
      m(prisma.site.findFirst).mockResolvedValue(
        stored({ ghBranch: 'trunk', rootDir: '/docs/' }),
      );
      for (const extra of [{}, { branch: 'trunk', rootDir: 'docs' }]) {
        const res = await post({ repository: 'a/b', ...extra });
        expect(res.status).toBe(200);
        expect((await res.json()).created).toBe(false);
      }
      expect(triggerGitHubSyncWorkflow).toHaveBeenCalledTimes(2);
      expect(createUserSite).not.toHaveBeenCalled();
      expect(prisma.site.update).not.toHaveBeenCalled();
    });

    it('restores a lost installation link', async () => {
      m(prisma.site.findFirst).mockResolvedValue(
        stored({
          installationRepositoryId: null,
          installationRepository: null,
        }),
      );
      expect((await post({ repository: 'a/b' })).status).toBe(200);
      expect(prisma.site.update).toHaveBeenCalledWith({
        where: { id: 's1' },
        data: { installationRepositoryId: 'row', ghRepository: 'Acme/notes' },
      });
    });

    it.each([
      [
        'a site not on GitHub',
        {
          ghRepository: null,
          ghBranch: null,
          installationRepositoryId: null,
          installationRepository: null,
        },
        {},
      ],
      [
        'another repository',
        { installationRepository: { repositoryId: BigInt(2) } },
        {},
      ],
      ['another branch', {}, { branch: 'dev' }],
      ['another folder', { rootDir: 'docs' }, { rootDir: '' }],
    ])('never touches %s', async (_, over, extra) => {
      m(prisma.site.findFirst).mockResolvedValue(stored(over));
      expect(await code(await post({ repository: 'a/b', ...extra }))).toEqual([
        409,
        'site_exists',
      ]);
      expect(prisma.site.update).not.toHaveBeenCalled();
      expect(triggerGitHubSyncWorkflow).not.toHaveBeenCalled();
    });

    it('two identical requests at once end up with one site', async () => {
      m(createUserSite).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'x',
        }),
      );
      m(prisma.site.findFirst)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(stored());
      const res = await post({ repository: 'a/b' });
      expect(res.status).toBe(200);
      expect((await res.json()).created).toBe(false);
    });
  });
});
