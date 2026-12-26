// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }));
vi.mock('@/lib/github', () => ({
  clearInstallationTokenCache: vi.fn(),
  generateGitHubAppJWT: vi.fn(async () => 'jwt'),
  getInstallationTokenByGitHubId: vi.fn(async () => 'token'),
}));
vi.mock('@/lib/cloudflare-worker', () => ({
  triggerGitHubSyncWorkflow: vi.fn(),
}));
vi.mock('@/lib/content-store', () => ({ fetchFile: vi.fn() }));
vi.mock('@/lib/restricted-site-markers', () => ({
  setSiteRestricted: vi.fn(async () => undefined),
}));
vi.mock('@/lib/typesense', () => ({
  createSiteCollection: vi.fn(async () => undefined),
}));
vi.mock('@/server/db', () => ({
  default: {
    site: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
    },
    blob: { count: vi.fn(), findMany: vi.fn() },
    publishFile: { findMany: vi.fn() },
  },
}));

import { encodeSlug } from '@flowershow/core';
import { triggerGitHubSyncWorkflow } from '@/lib/cloudflare-worker';
import { clearInstallationTokenCache } from '@/lib/github';
import { fetchFile } from '@/lib/content-store';
import { setSiteRestricted } from '@/lib/restricted-site-markers';
import prisma from '@/server/db';
import { previewSubdomain } from './address';
import { readyComment } from './comment';
import { endPreviews } from './end-previews';
import { canPush } from './github';
import { changesSite, handlePullRequestEvent } from './pull-request-event';
import { endStalePreviews, reportBuild } from './worker-reports';

const db = prisma as any;
const HEAD = '3f9c1ab00000000000000000000000000000000f';
const MARKER = '<!-- flowershow-preview:live-1 -->';

/** GitHub, as the app sees it: one pull request, its files and its comments. */
let github: {
  pr: any;
  prReads: any[]; // answers for the next reads, before `pr`
  files: any[];
  comments: any[];
  status: number;
};
const pullRequest = (over: any = {}) => ({
  state: 'open',
  head: { sha: HEAD, repo: { id: 7 } },
  base: { ref: 'main', repo: { id: 7 } },
  user: { login: 'priya' },
  ...over,
});

const liveSite = (over: any = {}) => ({
  id: 'live-1',
  userId: 'owner-1',
  subdomain: 'handbook-acme',
  ghBranch: 'main',
  rootDir: null,
  plan: 'PREMIUM',
  planSource: 'SITE',
  privacyMode: 'PUBLIC',
  configJson: null,
  installationRepository: { id: 'repo-row' },
  prPreviews: true,
  previews: [],
  ...over,
});

const event = (action: string) => ({
  action,
  installation: { id: 99 },
  repository: { id: 7, full_name: 'acme/handbook' },
  pull_request: { number: 42 },
});

beforeEach(() => {
  vi.clearAllMocks();
  github = {
    pr: pullRequest(),
    prReads: [],
    files: [{ filename: 'policies/leave.md' }],
    comments: [],
    status: 200,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: any = {}) => {
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: github.status });
      if (init.method === 'POST' || init.method === 'PATCH') {
        const { body } = JSON.parse(init.body);
        if (init.method === 'POST') {
          github.comments.push({
            id: github.comments.length + 1,
            body,
            performed_via_github_app: { id: 'test-app-id' },
          });
        } else {
          const id = Number(url.split('/').pop());
          github.comments.find((c) => c.id === id).body = body;
        }
        return json({});
      }
      if (url.includes('/files?')) return json(github.files);
      if (url.includes('/comments?')) return json(github.comments);
      return json(github.prReads.shift() ?? github.pr);
    }),
  );
  vi.mocked(fetchFile).mockResolvedValue(null);
  vi.mocked(triggerGitHubSyncWorkflow).mockResolvedValue(undefined as never);
  db.site.findMany.mockResolvedValue([liveSite()]);
  db.site.findUnique.mockResolvedValue(liveSite());
  db.site.findFirst.mockResolvedValue({ id: 'preview-1' });
  db.site.count.mockResolvedValue(0);
  db.site.upsert.mockResolvedValue({ id: 'preview-1' });
  db.site.updateMany.mockResolvedValue({ count: 1 });
});

const builds = () =>
  vi.mocked(triggerGitHubSyncWorkflow).mock.calls.map(([params]) => params);

describe('pull request events', () => {
  it.each(['opened', 'reopened', 'synchronize'])(
    '%s builds the head commit under the preview, never the live site',
    async (action) => {
      await handlePullRequestEvent(event(action));

      expect(builds()).toHaveLength(1);
      const row = db.site.upsert.mock.calls[0][0];
      expect(builds()[0]).toMatchObject({
        siteId: 'preview-1',
        ghRepository: 'acme/handbook',
        ghBranch: HEAD,
        previewPublishId: row.update.previewPublishId,
      });
      expect(row.create).toMatchObject({
        userId: 'owner-1',
        isTemporary: true,
        previewOfId: 'live-1',
        previewPrNumber: 42,
        projectName: row.create.subdomain,
      });
      // A push event must never match a preview.
      expect(row.create).not.toHaveProperty('ghRepository');
      expect(row.create).not.toHaveProperty('installationRepositoryId');
      expect(setSiteRestricted).toHaveBeenCalledWith('preview-1', false);
    },
  );

  it.each([
    ['a fork', { head: { sha: HEAD, repo: { id: 8 } } }],
    ['a deleted fork', { head: { sha: HEAD, repo: null } }],
    ['Dependabot', { user: { login: 'dependabot[bot]' } }],
    ['another base branch', { base: { ref: 'dev', repo: { id: 7 } } }],
  ])('ignores a pull request from/to %s, without a comment', async (_, pr) => {
    github.pr = pullRequest(pr);
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toEqual([]);
    expect(github.comments).toEqual([]);
  });

  it.each([
    ['not Premium', { plan: 'FREE' }],
    ['restricted', { privacyMode: 'PASSWORD' }],
    ['switched off', { prPreviews: false }],
    ['untouched', { rootDir: 'docs' }],
  ])('does not build for a site that is %s', async (_, over) => {
    db.site.findMany.mockResolvedValue([liveSite(over)]);
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toEqual([]);
  });

  it("goes by the published config.json, not the dashboard's filters", async () => {
    // The sync ignores the dashboard's, so the file is published.
    db.site.findMany.mockResolvedValue([
      liveSite({ configJson: { contentExclude: ['/policies'] } }),
    ]);
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toHaveLength(1);

    vi.mocked(triggerGitHubSyncWorkflow).mockClear();
    vi.mocked(fetchFile).mockResolvedValue('{"contentExclude":["/policies"]}');
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toEqual([]);
  });

  it('ends the preview when the pull request moved to another base', async () => {
    github.pr = pullRequest({ base: { ref: 'dev', repo: { id: 7 } } });
    db.site.findMany
      .mockResolvedValueOnce([liveSite({ previews: [{ id: 'preview-1' }] })])
      .mockResolvedValueOnce([{ id: 'preview-1' }]);
    await handlePullRequestEvent(event('synchronize'));
    expect(builds()).toEqual([]);
    expect(setSiteRestricted).toHaveBeenCalledWith('preview-1', true);
  });

  it("one site's failure does not stop another site's build", async () => {
    db.site.findMany
      .mockResolvedValueOnce([
        liveSite({ id: 'live-dev', ghBranch: 'dev', previews: [{ id: 'p' }] }),
        liveSite(),
      ])
      .mockRejectedValueOnce(new Error('db down'));
    await expect(handlePullRequestEvent(event('synchronize'))).rejects.toThrow(
      'db down',
    );
    expect(builds()).toHaveLength(1);
  });

  it('a build that cannot start still ends the preview of a closed pull request', async () => {
    vi.mocked(triggerGitHubSyncWorkflow).mockRejectedValue(new Error('down'));
    github.prReads = [pullRequest()];
    github.pr = pullRequest({ state: 'closed' });
    db.site.findMany
      .mockResolvedValueOnce([liveSite()])
      .mockResolvedValueOnce([{ id: 'preview-1' }]);
    await handlePullRequestEvent(event('opened'));
    expect(setSiteRestricted).toHaveBeenLastCalledWith('preview-1', true);
  });

  it('updates an existing preview even when no site file differs any more', async () => {
    db.site.findMany.mockResolvedValue([
      liveSite({ rootDir: 'docs', previews: [{ id: 'preview-1' }] }),
    ]);
    await handlePullRequestEvent(event('synchronize'));
    expect(builds()).toHaveLength(1);
  });

  it('says so when the site has 10 open previews', async () => {
    db.site.count.mockResolvedValue(10);
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toEqual([]);
    expect(github.comments[0].body).toContain('10 open previews');
  });

  it('closed ends the preview and edits its comment', async () => {
    github.pr = pullRequest({ state: 'closed' });
    github.comments = [
      { id: 1, body: MARKER, performed_via_github_app: null },
      { id: 2, body: MARKER, performed_via_github_app: { id: 'test-app-id' } },
    ];
    db.site.findMany
      .mockResolvedValueOnce([liveSite()])
      .mockResolvedValueOnce([{ id: 'preview-1' }]);
    await handlePullRequestEvent(event('closed'));

    expect(db.site.updateMany.mock.calls[0][0].data).toMatchObject({
      privacyMode: 'MEMBERS',
      previewPublishId: null,
    });
    expect(setSiteRestricted).toHaveBeenCalledWith('preview-1', true);
    // Someone else's comment with our marker is left alone.
    expect(github.comments[0].body).toBe(MARKER);
    expect(github.comments[1].body).toContain('preview removed');
  });

  it('a late "opened" for a closed pull request builds nothing', async () => {
    github.pr = pullRequest({ state: 'closed' });
    db.site.findMany.mockResolvedValueOnce([liveSite()]).mockResolvedValue([]);
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toEqual([]);
    expect(github.comments).toEqual([]);
  });

  it('a late "closed" for a reopened pull request ends nothing', async () => {
    await handlePullRequestEvent(event('closed'));
    expect(db.site.updateMany).not.toHaveBeenCalled();
  });

  it('ends the preview if the pull request closed during the setup', async () => {
    github.prReads = [pullRequest()];
    github.pr = pullRequest({ state: 'closed' });
    db.site.findMany
      .mockResolvedValueOnce([liveSite()])
      .mockResolvedValueOnce([{ id: 'preview-1' }]);
    await handlePullRequestEvent(event('opened'));
    expect(setSiteRestricted).toHaveBeenLastCalledWith('preview-1', true);
  });

  it('ends on the newest commit when a push overtakes the setup', async () => {
    const newer = pullRequest({ head: { sha: 'newer', repo: { id: 7 } } });
    github.prReads = [pullRequest()];
    github.pr = newer;
    await handlePullRequestEvent(event('opened'));
    expect(builds().map((b) => b.ghBranch)).toEqual([HEAD, 'newer']);
  });

  it('two simultaneous events share one row', async () => {
    db.site.upsert
      .mockRejectedValueOnce(Object.assign(new Error(), { code: 'P2002' }))
      .mockResolvedValueOnce({ id: 'preview-1' });
    await handlePullRequestEvent(event('opened'));
    expect(builds()).toHaveLength(1);
  });
});

describe('canPush', () => {
  const answer = (permission: string, id = 5, status = 200) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/user/5')
          ? new Response('{"id":5,"login":"priya"}')
          : new Response(JSON.stringify({ permission, user: { id } }), {
              status,
            }),
      ),
    );

  it.each([
    ['admin', true],
    ['write', true],
    ['read', false],
    ['none', false],
  ])('%s access: %s', async (permission, expected) => {
    answer(permission);
    await expect(canPush('99', 'acme/handbook', '5')).resolves.toBe(expected);
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(
      'https://api.github.com/repos/acme/handbook/collaborators/priya/permission',
    );
  });

  it('refuses when the login now belongs to someone else, or is unknown', async () => {
    answer('admin', 6);
    await expect(canPush('99', 'acme/handbook', '5')).resolves.toBe(false);
    answer('', 5, 404);
    await expect(canPush('99', 'acme/handbook', '5')).resolves.toBe(false);
  });

  it('gets a new token once when refused, as the permission may be new', async () => {
    answer('', 5, 403);
    await expect(canPush('99', 'acme/handbook', '5')).rejects.toThrow('403');
    expect(clearInstallationTokenCache).toHaveBeenCalledExactlyOnceWith('99');
    expect(fetch).toHaveBeenCalledTimes(3); // the user, then two tries
  });

  it('throws rather than guess when GitHub fails', async () => {
    answer('', 5, 502);
    await expect(canPush('99', 'acme/handbook', '5')).rejects.toThrow('502');
  });
});

describe('changesSite', () => {
  it('matches whole folder names, and builds when the list may be cut', () => {
    expect(changesSite(['docs/a.md'], '/docs/', {})).toBe(true);
    expect(changesSite(['docs-old/a.md'], '/docs/', {})).toBe(false);
    expect(changesSite(Array(3000).fill('src/a.ts'), '/docs/', {})).toBe(true);
  });
});

describe('previewSubdomain', () => {
  it('fits one DNS label and is stable, unguessable and per pull request', () => {
    const site = {
      id: 'live-1',
      subdomain: `${'a'.repeat(39)}-${'b'.repeat(23)}`,
    };
    const address = previewSubdomain(site, 42);
    expect(address).toMatch(/^[a-z0-9-]+[^-]-pr-42-[a-z0-9]{8}$/);
    expect(address.length).toBeLessThanOrEqual(63);
    expect(previewSubdomain(site, 42)).toBe(address);
    expect(previewSubdomain({ ...site, id: 'live-2' }, 42)).not.toBe(address);
  });
});

describe('endPreviews', () => {
  it('only ever matches previews', async () => {
    db.site.findMany.mockResolvedValue([{ id: 'preview-1' }]);
    await expect(endPreviews({ userId: 'owner-1' })).resolves.toEqual([
      'preview-1',
    ]);
    for (const call of [db.site.findMany, db.site.updateMany]) {
      expect(call.mock.calls[0][0].where.previewPrNumber).toEqual({
        not: null,
      });
    }
  });
});

describe('build reports', () => {
  const preview = (over: any = {}) => ({
    id: 'preview-1',
    projectName: 'p',
    subdomain: 'handbook-acme-pr-42-k7m2x9qd',
    customDomain: null,
    rootDir: null,
    user: { username: 'acme' },
    previewOfId: 'live-1',
    previewPrNumber: 42,
    previewHeadSha: HEAD,
    previewOf: {
      plan: 'PREMIUM',
      privacyMode: 'PUBLIC',
      prPreviews: true,
      ghBranch: 'main',
      installationRepository: {
        repositoryFullName: 'acme/handbook',
        installation: { installationId: BigInt(99) },
      },
    },
    ...over,
  });
  const build = { siteId: 'preview-1', publishId: 'pub-1' };

  beforeEach(() => {
    db.site.findFirst.mockResolvedValue(preview());
    db.site.findUnique.mockResolvedValue({
      expiresAt: new Date(Date.now() + 1e6),
    });
    db.blob.count.mockResolvedValue(3);
    db.blob.findMany.mockResolvedValue([
      { path: 'policies/leave.md', appPath: '/policies/leave', metadata: {} },
      { path: 'x.md', appPath: '/x', metadata: { publish: false } },
    ]);
    db.publishFile.findMany.mockResolvedValue([]);
  });

  it('posts one comment and edits it from then on', async () => {
    await reportBuild(build);
    await reportBuild(build);
    expect(github.comments).toHaveLength(1);
    const { body } = github.comments[0];
    expect(body).toContain('**Flowershow preview is ready**');
    expect(body).toContain('built from `3f9c1ab`');
    expect(body).toContain('pr-42-k7m2x9qd.test.localhost/policies/leave)');
    expect(body).not.toContain('x.md');
  });

  it('says so when the build could not be started', async () => {
    vi.mocked(triggerGitHubSyncWorkflow).mockRejectedValue(new Error('down'));
    db.site.findUnique
      .mockResolvedValueOnce(liveSite())
      .mockResolvedValue({ expiresAt: new Date(Date.now() + 1e6) });
    await expect(handlePullRequestEvent(event('opened'))).rejects.toThrow(
      'down',
    );
    expect(github.comments[0].body).toContain('could not build');
  });

  it('says nothing for a build that is no longer current', async () => {
    db.site.findFirst.mockResolvedValue(null);
    await reportBuild(build);
    expect(github.comments).toEqual([]);
  });

  it('a failed build cannot be called ready later', async () => {
    await reportBuild({ ...build, failure: 'bad_config' });
    expect(github.comments[0].body).toContain('could not build');
    expect(github.comments[0].body).toContain('valid JSON');
    expect(db.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'preview-1', previewPublishId: 'pub-1' },
      data: { previewPublishId: null },
    });
  });

  it('corrects the comment if the preview ended while it was written', async () => {
    db.site.findUnique.mockResolvedValue({ expiresAt: new Date(0) });
    await reportBuild(build);
    expect(github.comments[0].body).toContain('preview removed');
  });

  it.each([
    ['closed', { pr: pullRequest({ state: 'closed' }) }, {}, 1],
    ['open', {}, {}, 0],
    [
      'moved to another base',
      { pr: pullRequest({ base: { ref: 'dev', repo: { id: 7 } } }) },
      {},
      1,
    ],
    ['gone (404)', { status: 404 }, {}, 1],
    ['unknown, as GitHub is down', { status: 502 }, {}, 0],
    ['of a deleted site', {}, { previewOf: null }, 1],
  ])(
    'nightly, a preview whose pull request is %s',
    async (_, gh, row, ended) => {
      Object.assign(github, gh);
      db.site.findMany.mockResolvedValue([preview(row)]);
      await expect(endStalePreviews()).resolves.toEqual({ ended });
    },
  );
});

describe('the comment', () => {
  it('keeps crafted file names from adding links, mentions or lines', () => {
    const body = readyComment({
      siteUrl: 'https://p.flowershow.me',
      headSha: HEAD,
      pages: [
        {
          path: 'a`](https://evil.example)\n@team.md',
          appPath: `${encodeSlug('/café?#')}(1) x`,
        },
      ],
      failedPaths: ['b`<img src=x>`.md'],
    });
    expect(body).toContain(
      '- [`a](https://evil.example)@team.md`](https://p.flowershow.me/caf%C3%A9%3F%23%281%29%20x)',
    );
    expect(body).toContain('- `b<img src=x>.md`');
  });

  it('lists 10 pages, then how many more', () => {
    const pages = Array.from({ length: 14 }, (_, i) => ({
      path: `${i}.md`,
      appPath: `/${i}`,
    }));
    const body = readyComment({
      siteUrl: 'https://p',
      headSha: HEAD,
      pages,
      failedPaths: [],
    });
    expect(body).toContain('- and 4 more');
    expect(body).not.toContain('10.md');
  });
});
