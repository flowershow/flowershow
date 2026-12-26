// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: {
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app',
  },
}));
vi.mock('@/lib/github', () => ({
  getInstallationToken: vi.fn(async () => 'token'),
  githubJsonFetch: vi.fn(),
}));
vi.mock('@/server/db', () => ({
  default: {
    gitHubInstallation: { findMany: vi.fn() },
    gitHubInstallationRepository: { findMany: vi.fn() },
  },
}));

import { getInstallationToken, githubJsonFetch } from '@/lib/github';
import prisma from '@/server/db';
import {
  checkRepoSource,
  findRepoAccess,
  normalizeRootDir,
  parseRepository,
} from './github-site-source';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const INSTALL = 'https://cloud.flowershow.app/api/github-app/install';

beforeEach(() => {
  vi.clearAllMocks();
  m(prisma.gitHubInstallation.findMany).mockResolvedValue([]);
  m(prisma.gitHubInstallationRepository.findMany).mockResolvedValue([]);
});

describe('parseRepository', () => {
  it.each(['a/b', 'My-Org/my_repo.md', ' a/b '])('accepts %j', (r) =>
    expect(parseRepository(r)).toBe(r.trim()),
  );
  it.each([
    'a',
    'a/b/c',
    'https://github.com/a/b',
    'a/..',
    'a/.',
    '../b',
    'a/b?x=1',
    'a/b%2f',
    '',
  ])('rejects %j', (r) => expect(parseRepository(r)).toBeNull());
});

describe('normalizeRootDir', () => {
  it.each([
    ['docs', 'docs'],
    ['/docs//site/', 'docs/site'],
    ['./docs', 'docs'],
    ['', null],
    ['/', null],
    ['.', null],
    ['a/docs', undefined],
    ['a', 'a'],
    ['a/../b', undefined],
    ['a\\b', undefined],
    ['a\nb', undefined],
  ])('%j -> %j', (input, out) => expect(normalizeRootDir(input)).toBe(out));
});

describe('findRepoAccess', () => {
  const row = (fullName: string) => ({
    id: `row-${fullName}`,
    repositoryId: BigInt(1),
    repositoryFullName: fullName,
    installation: { id: 'inst', installationId: BigInt(42) },
  });

  it("only looks through the caller's own active installations", async () => {
    await findRepoAccess('u1', 'a/b');
    expect(
      m(prisma.gitHubInstallationRepository.findMany).mock.calls[0]![0].where
        .installation,
    ).toEqual({ userId: 'u1', suspendedAt: null });
  });

  it('matches any case and keeps the name GitHub uses', async () => {
    m(prisma.gitHubInstallationRepository.findMany).mockResolvedValue([
      row('Acme/Notes'),
    ]);
    expect(await findRepoAccess('u1', 'acme/notes')).toMatchObject({
      ok: true,
      fullName: 'Acme/Notes',
      githubInstallationId: '42',
    });
  });

  it('does not take my-repo for my_repo, which ILIKE does', async () => {
    m(prisma.gitHubInstallationRepository.findMany).mockResolvedValue([
      row('a/my-repo'),
    ]);
    expect(await findRepoAccess('u1', 'a/my_repo')).toMatchObject({
      ok: false,
      code: 'github_app_not_installed',
      installUrl: INSTALL,
    });
  });

  it('tells a missing repository apart from a missing installation', async () => {
    m(prisma.gitHubInstallation.findMany).mockResolvedValue([
      { accountLogin: 'Acme', accountId: BigInt(7), suspendedAt: null },
    ]);
    expect(await findRepoAccess('u1', 'acme/x')).toMatchObject({
      code: 'github_repo_not_granted',
      installUrl: `${INSTALL}?suggested_target_id=7`,
    });
    expect(await findRepoAccess('u1', 'other/x')).toMatchObject({
      code: 'github_app_not_installed',
    });
  });

  it('says when the installation is suspended', async () => {
    m(prisma.gitHubInstallation.findMany).mockResolvedValue([
      { accountLogin: 'acme', accountId: BigInt(7), suspendedAt: new Date() },
    ]);
    const r = await findRepoAccess('u1', 'acme/x');
    expect(r).toMatchObject({ code: 'github_repo_not_granted' });
    expect((r as { message: string }).message).toContain('suspended');
  });
});

describe('checkRepoSource', () => {
  const access = {
    ok: true as const,
    rowId: 'row',
    repositoryId: BigInt(1),
    fullName: 'a/b',
    installationDbId: 'inst',
    githubInstallationId: '42',
  };
  /** GitHub answering by path; anything else is a 404. */
  const github = (answers: Record<string, unknown>) =>
    m(githubJsonFetch).mockImplementation(async ({ url }: any) => {
      if (url in answers) return answers[url];
      throw new TRPCError({ code: 'NOT_FOUND', message: 'x' });
    });

  const repo = { default_branch: 'main', private: false };

  it('says so when the app can no longer read the repository', async () => {
    github({});
    for (const branch of [undefined, 'main']) {
      expect(await checkRepoSource(access, branch, null)).toMatchObject({
        code: 'github_repo_not_granted',
      });
    }
  });

  it('uses the default branch', async () => {
    github({
      '/repos/a/b': { default_branch: 'trunk', private: true },
      '/repos/a/b/branches/trunk': { name: 'trunk' },
    });
    expect(await checkRepoSource(access, undefined, null)).toEqual({
      ok: true,
      branch: 'trunk',
      isPrivate: true,
    });
    expect(getInstallationToken).toHaveBeenCalledWith('inst');
  });

  it('escapes the branch and folder in the URL', async () => {
    github({
      '/repos/a/b': repo,
      '/repos/a/b/branches/feat%2Fx': { name: 'feat/x' },
      '/repos/a/b/contents/my%20docs/a%3Fb?ref=feat%2Fx': [],
    });
    expect(await checkRepoSource(access, 'feat/x', 'my docs/a?b')).toEqual({
      ok: true,
      branch: 'feat/x',
      isPrivate: false,
    });
  });

  it('refuses a missing branch, a missing folder and a file', async () => {
    github({
      '/repos/a/b': repo,
      '/repos/a/b/branches/main': { name: 'main' },
      '/repos/a/b/contents/README.md?ref=main': { type: 'file' },
    });
    expect(await checkRepoSource(access, 'nope', null)).toMatchObject({
      code: 'branch_not_found',
    });
    for (const dir of ['nope', 'README.md']) {
      expect(await checkRepoSource(access, 'main', dir)).toMatchObject({
        code: 'root_dir_not_found',
      });
    }
  });

  it('reports GitHub being down', async () => {
    m(githubJsonFetch).mockRejectedValue(new Error('timeout'));
    expect(await checkRepoSource(access, 'main', null)).toMatchObject({
      code: 'github_unavailable',
    });
  });
});
