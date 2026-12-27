import { SyncRequestSchema } from '@flowershow/api-contract';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mocks must be declared before the imports they affect (vi.mock is hoisted)

vi.mock('@/lib/cli-auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cli-auth')>()),
  validateAccessToken: vi.fn().mockResolvedValue({ userId: 'user-1' }),
}));

vi.mock('@/server/db', () => ({
  default: {
    $queryRaw: vi.fn(),
    site: { findUnique: vi.fn() },
    blob: { findMany: vi.fn() },
    publish: { create: vi.fn(), findMany: vi.fn() },
    publishFile: {
      updateMany: vi.fn(),
      createMany: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

vi.mock('@/lib/content-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/content-store')>()),
  deleteFile: vi.fn().mockResolvedValue(undefined),
  fetchFile: vi.fn().mockResolvedValue(null),
  generatePresignedUploadUrl: vi
    .fn()
    .mockResolvedValue('https://s3.example.com/presigned'),
}));

// Wrap (not replace) the real function so the storage-limit tests below still
// exercise it, while we can assert on its arguments.
const noteOverLimit = vi.hoisted(() => vi.fn());
vi.mock('@/lib/storage-limits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storage-limits')>();
  noteOverLimit.mockImplementation(actual.noteStorageOverLimit);
  return { ...actual, noteStorageOverLimit: noteOverLimit };
});

vi.mock('@/lib/cloudflare-worker', () => ({
  startPublishFinalizerWorkflow: vi.fn().mockResolvedValue(undefined),
  terminatePublishFinalizerWorkflows: vi.fn().mockResolvedValue(undefined),
}));

const posthogCapture = vi.hoisted(() => vi.fn());

vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: posthogCapture,
    captureException: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('@/lib/otel-logger', () => ({
  log: vi.fn(),
  flushLogs: vi.fn().mockResolvedValue(undefined),
  SeverityNumber: { ERROR: 17 },
}));

import {
  ANONYMOUS_USER_ID,
  generateSiteClaimToken,
} from '@/lib/anonymous-user';
import { validateAccessToken } from '@/lib/cli-auth';
import { startPublishFinalizerWorkflow } from '@/lib/cloudflare-worker';
import {
  deleteFile,
  fetchFile,
  generatePresignedUploadUrl,
} from '@/lib/content-store';
import { markMcpInternal } from '@/lib/mcp/internal-request';
import prisma from '@/server/db';
import { POST } from './route';

const SITE_ID = 'site-1';
const USER_ID = 'user-1';
const PUBLISH_ID = 'publish-1';

function makeRequest(
  body: unknown,
  opts: { searchParams?: string; headers?: Record<string, string> } = {},
): NextRequest {
  const url = `http://localhost/api/sites/id/${SITE_ID}/sync${
    opts.searchParams ? `?${opts.searchParams}` : ''
  }`;
  return new NextRequest(url, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer fs_cli_test',
      'X-Flowershow-CLI-Version': '2.1.0',
      ...opts.headers,
    },
  });
}

function makeParams(siteId: string) {
  return { params: Promise.resolve({ siteId }) };
}

const ownedSite = { id: SITE_ID, userId: USER_ID };

describe('POST /api/sites/id/[siteId]/sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.site.findUnique).mockResolvedValue(ownedSite as any);
    vi.mocked(prisma.blob.findMany).mockResolvedValue([]);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ total: BigInt(0) }]);
    vi.mocked(prisma.publish.create).mockResolvedValue({
      id: PUBLISH_ID,
    } as any);
    vi.mocked(prisma.publish.findMany).mockResolvedValue([]);
    vi.mocked(prisma.publishFile.updateMany).mockResolvedValue({
      count: 0,
    } as any);
    vi.mocked(prisma.publishFile.createMany).mockResolvedValue({
      count: 0,
    } as any);
    vi.mocked(prisma.publishFile.findMany).mockResolvedValue([]);
  });

  describe('Content Include / Content Exclude settings', () => {
    const file = (path: string, sha = 'new') => ({ path, size: 1, sha });
    const page = file('page.md');
    const draft = file('drafts/a.md');
    const withSettings = (configJson: unknown) =>
      vi
        .mocked(prisma.site.findUnique)
        .mockResolvedValue({ ...ownedSite, configJson } as any);
    const onSite = (...files: ReturnType<typeof file>[]) =>
      vi
        .mocked(prisma.blob.findMany)
        .mockResolvedValue(
          files.map((f) => ({ ...f, updatedAt: new Date() })) as any,
        );
    const sync = async (files: unknown[], searchParams?: string) => {
      const res = await POST(
        makeRequest({ files }, { searchParams }),
        makeParams(SITE_ID),
      );
      return { status: res.status, body: await res.json() };
    };
    const paths = (urls: { path: string }[]) => urls.map((u) => u.path);

    beforeEach(() => {
      vi.mocked(prisma.publishFile.findFirst).mockResolvedValue(null);
      vi.mocked(fetchFile).mockResolvedValue(null);
      withSettings({ contentExclude: ['drafts/'] });
    });

    it('does not upload an excluded file, and lists it', async () => {
      const { body } = await sync([page, draft]);
      expect(paths(body.toUpload)).toEqual(['page.md']);
      expect(body.excluded).toEqual(['drafts/a.md']);
    });

    it('removes an excluded file that is already on the site', async () => {
      onSite(page, draft);
      const { body } = await sync([page, draft]);
      expect(body.deleted).toEqual(['drafts/a.md']);
      expect(body.unchanged).toEqual(['page.md']);
    });

    it('applies to dry runs without deleting anything', async () => {
      onSite(page, draft);
      const { body } = await sync([page, draft], 'dryRun=true');
      expect(body.deleted).toEqual(['drafts/a.md']);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('lets the published config.json win', async () => {
      vi.mocked(fetchFile).mockResolvedValue('{"contentExclude":[]}');
      const config = file('config.json');
      onSite(config);
      const { body } = await sync([config, page, draft]);
      expect(paths(body.toUpload)).toEqual(['page.md', 'drafts/a.md']);
      expect(body.excluded).toBeUndefined();
    });

    it.each([
      ['changed', 'old', null],
      ['still uploading', 'new', { id: 'pf' }],
    ])(
      'holds back new files but keeps published ones when config.json is %s',
      async (_name, sha, uploading) => {
        vi.mocked(fetchFile).mockResolvedValue('{"contentExclude":["/x"]}');
        vi.mocked(prisma.publishFile.findFirst).mockResolvedValue(
          uploading as any,
        );
        const live = file('drafts/live.md');
        onSite(file('config.json', sha), live);
        const { body } = await sync([file('config.json'), page, draft, live]);
        expect(body.excluded).toEqual(['drafts/a.md']);
        expect(body.deleted).toEqual([]);
        expect(body.unchanged).toContain('drafts/live.md');
      },
    );

    it.each([[{ contentInclude: ['*.md'] }], [{ contentExclude: ['/'] }]])(
      'publishes and deletes nothing when no file is left: %j',
      async (settings) => {
        withSettings(settings);
        onSite(page);
        const { status, body } = await sync([page, file('custom.css')]);
        expect(status).toBe(400);
        expect(body.message).toMatch(/leave out every file/);
        expect(deleteFile).not.toHaveBeenCalled();
        expect(prisma.publish.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a full publish without it', { files: [page, draft] }],
      [
        'a merge that deletes it',
        { files: [page, draft], mode: 'merge', delete: ['config.json'] },
      ],
    ])(
      'does not use the rules of a config.json removed by %s',
      async (_name, body) => {
        vi.mocked(fetchFile).mockResolvedValue('{"contentExclude":[]}');
        onSite(file('config.json'));
        const res = await POST(makeRequest(body), makeParams(SITE_ID));
        expect((await res.json()).excluded).toEqual(['drafts/a.md']);
      },
    );

    it('reads a published config.json that starts with a byte order mark', async () => {
      vi.mocked(fetchFile).mockResolvedValue('\uFEFF{"contentExclude":[]}');
      const config = file('config.json');
      onSite(config, draft);
      const { body } = await sync([config, page, draft]);
      expect(body.deleted).toEqual([]);
      expect(body.excluded).toBeUndefined();
    });

    it.each([['{not json'], ['{"contentExclude":null}']])(
      'uses the settings when config.json has no usable rules: %s',
      async (text) => {
        vi.mocked(fetchFile).mockResolvedValue(text);
        const config = file('config.json');
        onSite(config);
        const { body } = await sync([config, page, draft]);
        expect(body.excluded).toEqual(['drafts/a.md']);
      },
    );

    it('publishes a new config.json even when the settings leave out the rest', async () => {
      withSettings({ contentInclude: ['*.md'] });
      const { status, body } = await sync([file('config.json'), page]);
      expect(status).toBe(200);
      expect(paths(body.toUpload)).toEqual(['config.json']);
      expect(body.excluded).toEqual(['page.md']);
    });

    it('does not empty a site when config.json changes and every page moved', async () => {
      withSettings({ contentInclude: ['*.md'] });
      onSite(file('config.json', 'old'), file('old.md'));
      const { status } = await sync([file('config.json'), file('new/old.md')]);
      expect(status).toBe(400);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('uses the settings when config.json is removed while still uploading', async () => {
      vi.mocked(prisma.publishFile.findFirst).mockResolvedValue({
        id: 'pf',
      } as any);
      onSite(page, draft);
      const { body } = await sync([page, draft]);
      expect(body.deleted).toEqual(['drafts/a.md']);
    });

    it('changes nothing when the published config.json cannot be read', async () => {
      vi.mocked(fetchFile).mockRejectedValue(new Error('storage down'));
      const config = file('config.json');
      onSite(config, page, draft);
      const { status } = await sync([config, page, draft]);
      expect(status).toBe(500);
      expect(deleteFile).not.toHaveBeenCalled();
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('merge publishes what is left without removing anything', async () => {
      onSite(draft);
      const res = await POST(
        makeRequest({ files: [file('custom.css'), draft], mode: 'merge' }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(paths(body.toUpload)).toEqual(['custom.css']);
      expect(body.deleted).toEqual([]);
      expect(body.excluded).toEqual(['drafts/a.md']);
    });

    it('ignores blank and malformed rules', async () => {
      withSettings({ contentExclude: [''], contentInclude: 'page.md' });
      const { body } = await sync([page, draft]);
      expect(paths(body.toUpload)).toEqual(['page.md', 'drafts/a.md']);
    });
  });

  describe('authentication', () => {
    it('returns 401 when token is invalid', async () => {
      vi.mocked(validateAccessToken).mockResolvedValueOnce(null);

      const res = await POST(makeRequest({ files: [] }), makeParams(SITE_ID));

      expect(res.status).toBe(401);
      expect((await res.json()).error).toBe('unauthorized');
    });

    it('returns 426 when CLI version is outdated', async () => {
      const res = await POST(
        makeRequest(
          { files: [] },
          { headers: { 'X-Flowershow-CLI-Version': '0.9.0' } },
        ),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(426);
    });
  });

  describe('site access', () => {
    it('returns 404 when site does not exist', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValueOnce(null);

      const res = await POST(makeRequest({ files: [] }), makeParams(SITE_ID));

      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe('not_found');
    });

    it('returns 403 when site belongs to another user', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValueOnce({
        id: SITE_ID,
        userId: 'other-user',
        plan: 'FREE',
        members: [],
      } as any);

      const res = await POST(makeRequest({ files: [] }), makeParams(SITE_ID));

      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('forbidden');
    });
  });

  describe('file diff computation', () => {
    it('puts new files in toUpload', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      const res = await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc123' }] }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.toUpload).toHaveLength(1);
      expect(body.toUpload[0].path).toBe('new.md');
      expect(body.toUpdate).toHaveLength(0);
      expect(body.unchanged).toHaveLength(0);
      expect(body.deleted).toHaveLength(0);
    });

    it('puts files with a changed sha in toUpdate', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'existing.md', sha: 'old-sha' },
      ] as any);

      const res = await POST(
        makeRequest({
          files: [{ path: 'existing.md', size: 100, sha: 'new-sha' }],
        }),
        makeParams(SITE_ID),
      );

      const body = await res.json();
      expect(body.toUpload).toHaveLength(0);
      expect(body.toUpdate).toHaveLength(1);
      expect(body.toUpdate[0].path).toBe('existing.md');
      expect(body.unchanged).toHaveLength(0);
    });

    it('puts files with an identical sha in unchanged', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'same.md', sha: 'same-sha' },
      ] as any);

      const res = await POST(
        makeRequest({
          files: [{ path: 'same.md', size: 100, sha: 'same-sha' }],
        }),
        makeParams(SITE_ID),
      );

      const body = await res.json();
      expect(body.unchanged).toContain('same.md');
      expect(body.toUpload).toHaveLength(0);
      expect(body.toUpdate).toHaveLength(0);
    });

    it('deletes blobs no longer present in local files', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'orphan.md', sha: 'sha1' },
      ] as any);

      const res = await POST(makeRequest({ files: [] }), makeParams(SITE_ID));

      const body = await res.json();
      expect(body.deleted).toContain('orphan.md');
      expect(deleteFile).toHaveBeenCalledWith({
        projectId: SITE_ID,
        path: 'orphan.md',
      });
    });

    it('computes all four categories in one pass', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'updated.md', sha: 'old-sha' },
        { path: 'unchanged.md', sha: 'same-sha' },
        { path: 'orphan.md', sha: 'orphan-sha' },
      ] as any);

      const res = await POST(
        makeRequest({
          files: [
            { path: 'new.md', size: 100, sha: 'new-sha' },
            { path: 'updated.md', size: 100, sha: 'changed-sha' },
            { path: 'unchanged.md', size: 100, sha: 'same-sha' },
          ],
        }),
        makeParams(SITE_ID),
      );

      const body = await res.json();
      expect(body.toUpload.map((f: { path: string }) => f.path)).toContain(
        'new.md',
      );
      expect(body.toUpdate.map((f: { path: string }) => f.path)).toContain(
        'updated.md',
      );
      expect(body.unchanged).toContain('unchanged.md');
      expect(body.deleted).toContain('orphan.md');
    });
  });

  describe('merge mode', () => {
    const existing = [
      { path: 'index.md', sha: 'index-sha', size: 10 },
      { path: 'about.md', sha: 'about-sha', size: 10 },
      { path: 'old.md', sha: 'old-sha', size: 10 },
    ];

    it('keeps existing files that are not sent', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(existing as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'about.md', size: 12, sha: 'about-new' }],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.toUpdate.map((f: { path: string }) => f.path)).toEqual([
        'about.md',
      ]);
      expect(body.deleted).toEqual([]);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('deletes only the paths listed in delete, ignoring unknown paths', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(existing as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [],
          delete: ['old.md', 'never-existed.md'],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.deleted).toEqual(['old.md']);
      expect(deleteFile).toHaveBeenCalledTimes(1);
      expect(deleteFile).toHaveBeenCalledWith({
        projectId: SITE_ID,
        path: 'old.md',
      });
      expect(prisma.publishFile.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ path: 'old.md', changeType: 'deleted' }),
        ],
      });
    });

    it('rejects delete without mode merge', async () => {
      const res = await POST(
        makeRequest({ files: [], delete: ['old.md'] }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(400);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('rejects a path that is both sent and deleted', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(existing as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'old.md', size: 1, sha: 'x' }],
          delete: ['old.md'],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(400);
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('rejects an unknown mode without deleting anything', async () => {
      // Not Once: the request is refused before files are loaded.
      vi.mocked(prisma.blob.findMany).mockResolvedValue(existing as any);

      const res = await POST(
        makeRequest({ files: [], mode: 'append' }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'invalid_request' });
      expect(deleteFile).not.toHaveBeenCalled();
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('rejects a mode the contract build does not know, instead of replacing', async () => {
      // An app built against a contract that predates `mode` strips it.
      const stale = SyncRequestSchema.pick({ delete: true });
      const pick = vi
        .spyOn(SyncRequestSchema, 'pick')
        .mockReturnValueOnce(stale as any);
      vi.mocked(prisma.blob.findMany).mockResolvedValue(existing as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'about.md', size: 12, sha: 'about-new' }],
        }),
        makeParams(SITE_ID),
      );
      pick.mockRestore();

      expect(res.status).toBe(400);
      expect(deleteFile).not.toHaveBeenCalled();
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('still replaces by default when no mode is sent (CLI)', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(existing as any);

      const res = await POST(
        makeRequest({
          files: [{ path: 'index.md', size: 10, sha: 'index-sha' }],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      expect((await res.json()).deleted.sort()).toEqual(['about.md', 'old.md']);
    });

    it('applies the anonymous limits to the whole site after the merge', async () => {
      const ANON_OWNER = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
      vi.mocked(prisma.site.findUnique).mockResolvedValue({
        id: SITE_ID,
        userId: ANONYMOUS_USER_ID,
        anonymousOwnerId: ANON_OWNER,
        expiresAt: new Date(Date.now() + 86400000),
      } as any);
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
        Array.from({ length: 200 }, (_, i) => ({
          path: `p-${i}.html`,
          sha: `s-${i}`,
          size: 10,
        })) as any,
      );

      const res = await POST(
        makeRequest(
          {
            mode: 'merge',
            files: [{ path: 'one-more.html', size: 10, sha: 'x' }],
          },
          {
            headers: {
              Authorization: `Bearer ${generateSiteClaimToken(SITE_ID, ANON_OWNER)}`,
            },
          },
        ),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(413);
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    describe('anonymous whole-site limits', () => {
      const ANON_OWNER = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
      const anonRequest = (body: unknown) =>
        makeRequest(body, {
          headers: {
            Authorization: `Bearer ${generateSiteClaimToken(SITE_ID, ANON_OWNER)}`,
          },
        });
      const blobs = (n: number, size = 10) =>
        Array.from({ length: n }, (_, i) => ({
          path: `p-${i}.html`,
          sha: `s-${i}`,
          size,
        }));

      beforeEach(() => {
        vi.mocked(prisma.site.findUnique).mockResolvedValue({
          id: SITE_ID,
          userId: ANONYMOUS_USER_ID,
          anonymousOwnerId: ANON_OWNER,
          expiresAt: new Date(Date.now() + 86400000),
        } as any);
      });

      it('allows updating a file on a site at exactly 200 files', async () => {
        vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
          blobs(200) as any,
        );

        const res = await POST(
          anonRequest({
            mode: 'merge',
            files: [{ path: 'p-0.html', size: 10, sha: 'changed' }],
          }),
          makeParams(SITE_ID),
        );

        expect(res.status).toBe(200);
        expect((await res.json()).summary.toUpdate).toBe(1);
      });

      it('allows adding a file to a full site when a delete frees room', async () => {
        vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
          blobs(200) as any,
        );

        const res = await POST(
          anonRequest({
            mode: 'merge',
            files: [{ path: 'new.html', size: 10, sha: 'x' }],
            delete: ['p-1.html'],
          }),
          makeParams(SITE_ID),
        );

        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.summary.toUpload).toBe(1);
        expect(body.deleted).toEqual(['p-1.html']);
      });

      it('returns 413 when the merge takes the site over 50 MB', async () => {
        // 5 existing files of 10 MB each = 50 MB; one more byte is too much.
        vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
          blobs(5, 10 * 1024 * 1024) as any,
        );

        const res = await POST(
          anonRequest({
            mode: 'merge',
            files: [{ path: 'extra.html', size: 1, sha: 'x' }],
          }),
          makeParams(SITE_ID),
        );

        expect(res.status).toBe(413);
        expect((await res.json()).message).toMatch(/50 MB/);
        expect(prisma.publish.create).not.toHaveBeenCalled();
      });
    });

    it('cancels only earlier in-flight uploads of the paths it sends or deletes', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(existing as any);

      await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'about.md', size: 12, sha: 'about-new' }],
          delete: ['old.md'],
        }),
        makeParams(SITE_ID),
      );

      expect(prisma.publishFile.updateMany).toHaveBeenCalledWith({
        where: {
          publish: { siteId: SITE_ID, completedAt: null },
          status: 'uploading',
          publishId: { not: PUBLISH_ID },
          path: { in: ['about.md', 'old.md'] },
        },
        data: { status: 'canceled' },
      });
    });

    it('reports paths whose deletion failed in deleteFailed', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(existing as any);
      vi.mocked(deleteFile).mockRejectedValueOnce(new Error('R2 error'));

      const res = await POST(
        makeRequest({ mode: 'merge', files: [], delete: ['old.md'] }),
        makeParams(SITE_ID),
      );

      const body = await res.json();
      expect(body.deleted).toEqual([]);
      expect(body.deleteFailed).toEqual(['old.md']);
    });
  });

  describe('in-flight publishes (Blob table lagging the worker)', () => {
    const blobUpdatedAt = new Date('2026-01-01T00:00:00Z');
    const laterPublish = new Date('2026-01-01T00:05:00Z');

    it('does not report a path as unchanged while another publish is still uploading it', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'a.md', sha: 'same', updatedAt: blobUpdatedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        {
          path: 'a.md',
          status: 'uploading',
          changeType: 'updated',
          publish: { startedAt: laterPublish },
        },
      ] as any);

      const res = await POST(
        makeRequest({ files: [{ path: 'a.md', size: 1, sha: 'same' }] }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.unchanged).toEqual([]);
      expect(body.toUpdate.map((f: any) => f.path)).toEqual(['a.md']);
    });

    it('scopes the PublishFile lookup to the site, relevant rows and a bounded time window', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([] as any);
      const before = Date.now();

      await POST(
        makeRequest({ files: [{ path: 'a.md', size: 1, sha: 'x' }] }),
        makeParams(SITE_ID),
      );

      const [args] = vi.mocked(prisma.publishFile.findMany).mock.calls[0] ?? [];
      const where = (args as any).where;
      expect(where.OR).toEqual([
        { status: 'uploading' },
        { status: 'success', changeType: 'deleted' },
      ]);
      expect(where.publish.siteId).toBe(SITE_ID);
      // Bounded for unfinished publishes too, so orphans age out
      const gt = where.publish.startedAt.gt.getTime();
      expect(gt).toBeLessThan(before);
      expect(gt).toBeGreaterThan(before - 60 * 60 * 1000);
    });

    it('re-uploads a file another publish deleted before the Blob row was removed', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'gone.md', sha: 'same', updatedAt: blobUpdatedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        {
          path: 'gone.md',
          status: 'success',
          changeType: 'deleted',
          publish: { startedAt: laterPublish },
        },
      ] as any);

      const res = await POST(
        makeRequest({ files: [{ path: 'gone.md', size: 1, sha: 'same' }] }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.unchanged).toEqual([]);
      expect(body.toUpload.map((f: any) => f.path)).toEqual(['gone.md']);
    });

    it('does not report an already-deleted path as deleted again', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'gone.md', sha: 'x', updatedAt: blobUpdatedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        {
          path: 'gone.md',
          status: 'success',
          changeType: 'deleted',
          publish: { startedAt: laterPublish },
        },
      ] as any);

      const res = await POST(
        makeRequest({ files: [{ path: 'other.md', size: 1, sha: 'y' }] }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.deleted).toEqual([]);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('ignores a delete older than the Blob row (file was re-added since)', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'back.md', sha: 'same', updatedAt: laterPublish },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        {
          path: 'back.md',
          status: 'success',
          changeType: 'deleted',
          publish: { startedAt: blobUpdatedAt },
        },
      ] as any);

      const res = await POST(
        makeRequest({ files: [{ path: 'back.md', size: 1, sha: 'same' }] }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.unchanged).toEqual(['back.md']);
    });
  });

  describe('files that failed in an earlier publish', () => {
    const FAILED = {
      path: 'a.md',
      status: 'error',
      changeType: 'updated',
      publish: { startedAt: new Date('2026-01-01T00:00:00Z') },
    };
    const earlier = { startedAt: new Date('2025-12-31T00:00:00Z') };
    const later = { startedAt: new Date('2026-01-02T00:00:00Z') };

    // Answers each PublishFile lookup from the same rows, by status and path.
    async function sync(rows: any[], searchParams?: string) {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'a.md', sha: 'same', size: 1, updatedAt: later.startedAt },
        { path: 'b.md', sha: 'same', size: 1, updatedAt: later.startedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockImplementation((async ({
        where,
      }: any) => {
        if (where.OR) return []; // recent publishes still being processed
        expect(where.publish.siteId).toBe(SITE_ID);
        return rows.filter(
          (r) =>
            (where.status.in ?? [where.status]).includes(r.status) &&
            (!where.publish.startedAt ||
              r.publish.startedAt > where.publish.startedAt.gt) &&
            (!where.changeType || r.changeType !== where.changeType.not) &&
            (!where.path || where.path.in.includes(r.path)),
        );
      }) as any);
      const files = ['a.md', 'b.md'].map((path) => ({
        path,
        size: 1,
        sha: 'same',
      }));
      const res = await POST(
        makeRequest({ files }, { searchParams }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      return {
        toUpdate: body.toUpdate.map((f: any) => f.path),
        unchanged: body.unchanged,
      };
    }

    it('sends a file again when its last publish failed, though its hash is stored', async () => {
      expect(await sync([FAILED])).toEqual({
        toUpdate: ['a.md'],
        unchanged: ['b.md'],
      });
    });

    it('sends a file again that was never confirmed (expired)', async () => {
      const row = { ...FAILED, status: 'expired' };
      expect((await sync([row])).toUpdate).toEqual(['a.md']);
    });

    it('checks each file against its own failure', async () => {
      const bFailedLater = { ...FAILED, path: 'b.md', publish: later };
      const aOk = { ...FAILED, status: 'success', publish: later };
      const bOkBefore = {
        ...bFailedLater,
        status: 'success',
        publish: { startedAt: new Date('2026-01-01T12:00:00Z') },
      };
      expect(
        (await sync([FAILED, bFailedLater, aOk, bOkBefore])).toUpdate,
      ).toEqual(['b.md']);
    });

    it('reports it in a dry run too', async () => {
      expect((await sync([FAILED], 'dryRun=true')).toUpdate).toEqual(['a.md']);
    });

    it('leaves it alone once a later publish of it succeeded', async () => {
      const ok = { ...FAILED, status: 'success', publish: later };
      expect((await sync([FAILED, ok])).toUpdate).toEqual([]);
    });

    it('ignores a success from before the failure', async () => {
      const ok = { ...FAILED, status: 'success', publish: earlier };
      expect((await sync([FAILED, ok])).toUpdate).toEqual(['a.md']);
    });

    it('does not count a failed deletion as a failed file', async () => {
      const row = { ...FAILED, changeType: 'deleted' };
      expect((await sync([row])).toUpdate).toEqual([]);
    });
  });

  describe('merge mode with in-flight publishes', () => {
    const blobUpdatedAt = new Date('2026-01-01T00:00:00Z');
    const laterPublish = new Date('2026-01-01T00:05:00Z');
    const uploading = (path: string, changeType: 'added' | 'updated') => ({
      path,
      status: 'uploading',
      changeType,
      publish: { startedAt: laterPublish },
    });
    const deletedLater = (path: string) => ({
      path,
      status: 'success',
      changeType: 'deleted',
      publish: { startedAt: laterPublish },
    });

    it('uploads a file re-added right after a delete, even with the same sha', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'gone.md', sha: 'same', size: 1, updatedAt: blobUpdatedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        deletedLater('gone.md'),
      ] as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'gone.md', size: 1, sha: 'same' }],
        }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.unchanged).toEqual([]);
      expect(body.toUpload.map((f: any) => f.path)).toEqual(['gone.md']);
    });

    it('treats a sent path another publish is still uploading as changed', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'a.md', sha: 'same', size: 1, updatedAt: blobUpdatedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        uploading('a.md', 'updated'),
      ] as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'a.md', size: 1, sha: 'same' }],
        }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.unchanged).toEqual([]);
      expect(body.toUpdate.map((f: any) => f.path)).toEqual(['a.md']);
    });

    it('ignores a delete of a path a newer publish already deleted', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'gone.md', sha: 'x', size: 1, updatedAt: blobUpdatedAt },
      ] as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        deletedLater('gone.md'),
      ] as any);

      const res = await POST(
        makeRequest({ mode: 'merge', files: [], delete: ['gone.md'] }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.deleted).toEqual([]);
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('does not cancel uploads of unsent paths, so a later revert of one is still changed', async () => {
      const blobs = [
        { path: 'a.md', sha: 'a-old', size: 1, updatedAt: blobUpdatedAt },
        { path: 'b.md', sha: 'b-old', size: 1, updatedAt: blobUpdatedAt },
      ];
      // Another publish is uploading a new version of a.md.
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(blobs as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        uploading('a.md', 'updated'),
      ] as any);

      await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'b.md', size: 1, sha: 'b-new' }],
        }),
        makeParams(SITE_ID),
      );
      // The cancel is scoped to b.md: a.md's upload stays in flight.
      expect(prisma.publishFile.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ path: { in: ['b.md'] } }),
        }),
      );

      // Reverting a.md to the sha still in the Blob table must re-upload it,
      // or the in-flight upload would win.
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(blobs as any);
      vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
        uploading('a.md', 'updated'),
        uploading('b.md', 'updated'),
      ] as any);
      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'a.md', size: 1, sha: 'a-old' }],
        }),
        makeParams(SITE_ID),
      );
      const body = await res.json();
      expect(body.unchanged).toEqual([]);
      expect(body.toUpdate.map((f: any) => f.path)).toEqual(['a.md']);
    });

    describe('anonymous whole-site limits', () => {
      const ANON_OWNER = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
      const anonRequest = (body: unknown) =>
        makeRequest(body, {
          headers: {
            Authorization: `Bearer ${generateSiteClaimToken(SITE_ID, ANON_OWNER)}`,
          },
        });
      const blobs = (n: number) =>
        Array.from({ length: n }, (_, i) => ({
          path: `p-${i}.html`,
          sha: `s-${i}`,
          size: 10,
          updatedAt: blobUpdatedAt,
        }));

      beforeEach(() => {
        vi.mocked(prisma.site.findUnique).mockResolvedValue({
          id: SITE_ID,
          userId: ANONYMOUS_USER_ID,
          anonymousOwnerId: ANON_OWNER,
          expiresAt: new Date(Date.now() + 86400000),
        } as any);
      });

      it('counts new files other publishes are still uploading', async () => {
        vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
          blobs(199) as any,
        );
        vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
          uploading('pending.html', 'added'),
        ] as any);

        const res = await POST(
          anonRequest({
            mode: 'merge',
            files: [{ path: 'one-more.html', size: 10, sha: 'x' }],
          }),
          makeParams(SITE_ID),
        );

        expect(res.status).toBe(413);
        expect(prisma.publish.create).not.toHaveBeenCalled();
      });

      it('does not double-count an in-flight new file this merge sends or deletes', async () => {
        vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
          blobs(199) as any,
        );
        vi.mocked(prisma.publishFile.findMany).mockResolvedValueOnce([
          uploading('pending.html', 'added'),
          uploading('dropped.html', 'added'),
        ] as any);

        const res = await POST(
          anonRequest({
            mode: 'merge',
            files: [{ path: 'pending.html', size: 10, sha: 'x' }],
            delete: ['dropped.html'],
          }),
          makeParams(SITE_ID),
        );

        expect(res.status).toBe(200);
        expect((await res.json()).summary.toUpload).toBe(1);
      });
    });
  });

  describe('site that syncs from GitHub', () => {
    const githubSite = {
      ...ownedSite,
      ghRepository: 'alice/notes',
      installationRepositoryId: null,
      installationRepository: null,
    };
    const body = { files: [{ path: 'index.md', size: 10, sha: 'abc' }] };

    it('refuses a publish with 409 github_sync_conflict', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(githubSite as any);
      const res = await POST(makeRequest(body), makeParams(SITE_ID));
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error).toBe('github_sync_conflict');
      expect(json.message).toContain('alice/notes');
      expect(prisma.publish.create).not.toHaveBeenCalled();
      expect(deleteFile).not.toHaveBeenCalled();
    });

    it('publishes when the client opts in', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(githubSite as any);
      const res = await POST(
        makeRequest(body, {
          headers: { 'X-Flowershow-Allow-GitHub-Sync-Overwrite': 'true' },
        }),
        makeParams(SITE_ID),
      );
      expect(res.status).toBe(200);
      expect(prisma.publish.create).toHaveBeenCalled();
    });

    it('still answers dry runs (status checks change nothing)', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(githubSite as any);
      const res = await POST(
        makeRequest(body, { searchParams: 'dryRun=true' }),
        makeParams(SITE_ID),
      );
      expect(res.status).toBe(200);
    });

    it('refuses MCP (in-process) publishes too', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(githubSite as any);
      const req = markMcpInternal(makeRequest(body), { userId: USER_ID });
      const res = await POST(req, makeParams(SITE_ID));
      expect(res.status).toBe(409);
    });
  });

  describe('dryRun mode', () => {
    it('passes dryRun to the storage over-limit note', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);
      await POST(
        makeRequest(
          { files: [{ path: 'new.md', size: 100, sha: 'abc' }] },
          { searchParams: 'dryRun=true' },
        ),
        makeParams(SITE_ID),
      );
      expect(noteOverLimit).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Number),
        expect.any(Number),
        { dryRun: true },
      );
    });

    it('passes dryRun false on a real sync', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);
      await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );
      expect(noteOverLimit).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Number),
        expect.any(Number),
        { dryRun: false },
      );
    });

    it('returns the diff plan without creating a publish record', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      const res = await POST(
        makeRequest(
          { files: [{ path: 'new.md', size: 100, sha: 'abc' }] },
          { searchParams: 'dryRun=true' },
        ),
        makeParams(SITE_ID),
      );

      const body = await res.json();
      expect(body.dryRun).toBe(true);
      expect(body.toUpload).toHaveLength(1);
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('returns empty placeholder URLs without calling R2', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      const res = await POST(
        makeRequest(
          { files: [{ path: 'test.md', size: 100, sha: 'abc' }] },
          { searchParams: 'dryRun=true' },
        ),
        makeParams(SITE_ID),
      );

      const body = await res.json();
      expect(body.toUpload[0].uploadUrl).toBe('');
      expect(generatePresignedUploadUrl).not.toHaveBeenCalled();
    });
  });

  describe('upload limits', () => {
    const MBYTES = 1_048_576;
    const manifest = (n: number, size = 10) =>
      Array.from({ length: n }, (_, i) => ({
        path: `notes/${i}.md`,
        size,
        sha: `sha-${i}`,
      }));
    const published = (files: ReturnType<typeof manifest>) =>
      files.map((f) => ({ ...f, updatedAt: new Date() }));

    it('accepts a large site where only a few files changed', async () => {
      // 7000 files, 0.5 MB each (3.5 GB declared), 5 edited
      const site = manifest(7000, MBYTES / 2);
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
        published(site) as any,
      );
      const local = site.map((f, i) => (i < 5 ? { ...f, sha: 'edited' } : f));

      const res = await POST(
        makeRequest({ files: local }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.toUpdate).toHaveLength(5);
      expect(body.toUpload).toHaveLength(0);
      expect(body.unchanged).toHaveLength(6995);
    });

    it('returns the full plan on a dry run however many files would upload', async () => {
      const res = await POST(
        makeRequest({ files: manifest(1500) }, { searchParams: 'dryRun=true' }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      expect((await res.json()).toUpload).toHaveLength(1500);
    });

    it('allows 1000 uploads when the rest of the manifest is unchanged', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce(
        published(manifest(1)) as any,
      );

      const res = await POST(
        makeRequest({ files: manifest(1001) }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      expect((await res.json()).toUpload).toHaveLength(1000);
    });

    it('rejects a real sync that would upload more than 1000 files', async () => {
      const res = await POST(
        makeRequest({ files: manifest(1001) }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(413);
      expect((await res.json()).error).toBe('payload_too_large');
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('rejects a real sync that would upload more than 500 MB', async () => {
      const res = await POST(
        makeRequest({ files: manifest(6, 90 * MBYTES) }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(413);
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('reports a file over 100 MB on a dry run, rejects uploading it', async () => {
      const files = [
        ...manifest(2),
        { path: 'video.mp4', size: 150 * MBYTES, sha: 'v' },
      ];

      const dry = await POST(
        makeRequest({ files }, { searchParams: 'dryRun=true' }),
        makeParams(SITE_ID),
      );
      expect(dry.status).toBe(200);
      expect((await dry.json()).toUpload).toHaveLength(3);

      const res = await POST(makeRequest({ files }), makeParams(SITE_ID));
      expect(res.status).toBe(413);
      expect((await res.json()).error).toBe('file_too_large');
    });
  });

  describe('when there are no changes', () => {
    it('does not create a publish record', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'same.md', sha: 'same-sha' },
      ] as any);

      await POST(
        makeRequest({
          files: [{ path: 'same.md', size: 100, sha: 'same-sha' }],
        }),
        makeParams(SITE_ID),
      );

      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('does not start a finalizer workflow', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'same.md', sha: 'same-sha' },
      ] as any);

      await POST(
        makeRequest({
          files: [{ path: 'same.md', size: 100, sha: 'same-sha' }],
        }),
        makeParams(SITE_ID),
      );

      expect(startPublishFinalizerWorkflow).not.toHaveBeenCalled();
    });
  });

  describe('when there are changes', () => {
    it('creates a publish record', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );

      expect(prisma.publish.create).toHaveBeenCalledOnce();
    });

    it('starts the finalizer workflow with the publish and site IDs', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );

      expect(startPublishFinalizerWorkflow).toHaveBeenCalledWith(
        PUBLISH_ID,
        SITE_ID,
      );
    });

    it('returns the publishId in the response', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      const res = await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );

      expect((await res.json()).publishId).toBe(PUBLISH_ID);
    });

    it('returns summary counts', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'old.md', sha: 'old-sha' },
      ] as any);

      const res = await POST(
        makeRequest({
          files: [
            { path: 'new.md', size: 100, sha: 'abc' },
            { path: 'old.md', size: 100, sha: 'new-sha' },
          ],
        }),
        makeParams(SITE_ID),
      );

      const { summary } = await res.json();
      expect(summary.toUpload).toBe(1);
      expect(summary.toUpdate).toBe(1);
      expect(summary.deleted).toBe(0);
      expect(summary.unchanged).toBe(0);
    });
  });

  describe('Publish and PublishFile record tracking', () => {
    it('creates a Publish record with the correct siteId and source', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );

      expect(prisma.publish.create).toHaveBeenCalledWith({
        data: {
          siteId: SITE_ID,
          userId: USER_ID,
          source: 'cli',
          legacy: false,
        },
      });
    });

    it('records MCP publishes with source mcp and publish_method mcp', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        markMcpInternal(
          makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
          { userId: USER_ID },
        ),
        makeParams(SITE_ID),
      );

      expect(prisma.publish.create).toHaveBeenCalledWith({
        data: {
          siteId: SITE_ID,
          userId: USER_ID,
          source: 'mcp',
          legacy: false,
        },
      });
      expect(posthogCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'content_published',
          properties: expect.objectContaining({ publish_method: 'mcp' }),
        }),
      );
    });

    it('creates a PublishFile with changeType "added" and status "uploading" for new files', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );

      expect(prisma.publishFile.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            publishId: PUBLISH_ID,
            path: 'new.md',
            changeType: 'added',
            status: 'uploading',
            presignedUrlExpiresAt: expect.any(Date),
          }),
        ]),
      });
    });

    it('creates a PublishFile with changeType "updated" and status "uploading" for modified files', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'modified.md', sha: 'old-sha' },
      ] as any);

      await POST(
        makeRequest({
          files: [{ path: 'modified.md', size: 100, sha: 'new-sha' }],
        }),
        makeParams(SITE_ID),
      );

      expect(prisma.publishFile.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            publishId: PUBLISH_ID,
            path: 'modified.md',
            changeType: 'updated',
            status: 'uploading',
          }),
        ]),
      });
    });

    it('creates a PublishFile with changeType "deleted" and status "success" when R2 deletion succeeds', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'gone.md', sha: 'sha1' },
      ] as any);

      await POST(makeRequest({ files: [] }), makeParams(SITE_ID));

      expect(prisma.publishFile.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            publishId: PUBLISH_ID,
            path: 'gone.md',
            changeType: 'deleted',
            status: 'success',
          }),
        ]),
      });
    });

    it('creates a PublishFile with status "error" when R2 deletion fails', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([
        { path: 'stuck.md', sha: 'sha1' },
      ] as any);
      vi.mocked(deleteFile).mockRejectedValueOnce(new Error('R2 error'));

      await POST(makeRequest({ files: [] }), makeParams(SITE_ID));

      expect(prisma.publishFile.createMany).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            path: 'stuck.md',
            changeType: 'deleted',
            status: 'error',
          }),
        ]),
      });
    });

    it('cancels in-flight PublishFile rows from prior publishes', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        makeRequest({ files: [{ path: 'new.md', size: 100, sha: 'abc' }] }),
        makeParams(SITE_ID),
      );

      // Replace mode supersedes every earlier upload, whatever its path.
      expect(prisma.publishFile.updateMany).toHaveBeenCalledWith({
        where: {
          publish: { siteId: SITE_ID, completedAt: null },
          status: 'uploading',
          publishId: { not: PUBLISH_ID },
        },
        data: { status: 'canceled' },
      });
    });

    it('does not create PublishFile records for legacy clients', async () => {
      vi.mocked(prisma.blob.findMany).mockResolvedValueOnce([]);

      await POST(
        makeRequest(
          { files: [{ path: 'new.md', size: 100, sha: 'abc' }] },
          { headers: { 'X-Flowershow-CLI-Version': '2.0.9' } },
        ),
        makeParams(SITE_ID),
      );

      expect(prisma.publishFile.createMany).not.toHaveBeenCalled();
    });
  });

  describe('claim-token (anonymous) publishing', () => {
    const ANON_OWNER = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
    const anonSite = {
      id: SITE_ID,
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON_OWNER,
      expiresAt: new Date(Date.now() + 86400000),
    };
    const claimHeaders = (siteId = SITE_ID) => ({
      Authorization: `Bearer ${generateSiteClaimToken(siteId, ANON_OWNER)}`,
    });
    const htmlFiles = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        path: `page-${i}.html`,
        size: 10,
        sha: `sha-${i}`,
      }));

    it('returns 413 when an anonymous site uploads more than 200 files', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(anonSite as any);

      const res = await POST(
        makeRequest({ files: htmlFiles(201) }, { headers: claimHeaders() }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(413);
      expect((await res.json()).error).toBe('payload_too_large');
      expect(validateAccessToken).not.toHaveBeenCalled();
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('returns upload URLs for a small HTML publish on an anonymous site', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(anonSite as any);

      const res = await POST(
        makeRequest({ files: htmlFiles(2) }, { headers: claimHeaders() }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.toUpload).toHaveLength(2);
      expect(body.toUpload[0].uploadUrl).toBe(
        'https://s3.example.com/presigned',
      );
      expect(validateAccessToken).not.toHaveBeenCalled();
      expect(prisma.site.findUnique).toHaveBeenCalledTimes(1);
      expect(posthogCapture).toHaveBeenCalledWith(
        expect.objectContaining({ distinctId: `anon:${SITE_ID}` }),
      );
    });

    it('passes through a 403 when the claim token is for a different site', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(anonSite as any);

      const res = await POST(
        makeRequest(
          { files: htmlFiles(1) },
          { headers: claimHeaders('some-other-site') },
        ),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe('forbidden');
      expect(prisma.publish.create).not.toHaveBeenCalled();
    });

    it('returns 410 when the anonymous site has expired', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue({
        ...anonSite,
        expiresAt: new Date(Date.now() - 1000),
      } as any);

      const res = await POST(
        makeRequest({ files: htmlFiles(1) }, { headers: claimHeaders() }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(410);
    });

    it('skips the storage check for anonymous sites', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(anonSite as any);

      const res = await POST(
        makeRequest({ files: htmlFiles(1) }, { headers: claimHeaders() }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('returns 401 for a tampered claim token', async () => {
      const res = await POST(
        makeRequest(
          { files: htmlFiles(1) },
          { headers: { Authorization: 'Bearer fs_claim_not-a-jwt' } },
        ),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(401);
    });
  });

  describe('storage limits', () => {
    const MBYTES = 1_048_576;
    const freeSite = {
      id: SITE_ID,
      userId: USER_ID,
      plan: 'FREE',
      storageAllowanceBytes: null,
      projectName: 'notes',
    };

    const THREE = [
      { path: 'a.bin', size: 84 * MBYTES, sha: 'a' },
      { path: 'b.bin', size: 84 * MBYTES, sha: 'b' },
      { path: 'c.bin', size: 84 * MBYTES, sha: 'c' },
    ];

    it('queries the Free pool with the site owner id', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(freeSite as any);

      await POST(
        makeRequest({ files: [{ path: 'a.bin', size: 1, sha: 'a' }] }),
        makeParams(SITE_ID),
      );

      const poolCall = vi
        .mocked(prisma.$queryRaw)
        .mock.calls.find((c) => (c[0] as any).join('').includes('s.user_id'));
      expect(poolCall).toBeDefined();
      expect(poolCall!.slice(1)).toContain(USER_ID);
    });

    it('still publishes (and warns) on a Free site when a replace totals 250 MB', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(freeSite as any);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const res = await POST(
        makeRequest({
          files: [
            { path: 'a.bin', size: 84 * MBYTES, sha: 'a' },
            { path: 'b.bin', size: 84 * MBYTES, sha: 'b' },
            { path: 'c.bin', size: 84 * MBYTES, sha: 'c' },
          ],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      expect(warn).toHaveBeenCalled();
      expect(prisma.publish.create).toHaveBeenCalled();
    });

    it('does not reject dry runs over the limit', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(freeSite as any);
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const res = await POST(
        makeRequest({ files: THREE }, { searchParams: 'dryRun=true' }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
    });

    it('allows a merge that shrinks a Free site near the limit overall', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(freeSite as any);
      vi.mocked(prisma.blob.findMany).mockResolvedValue([
        { path: 'big.bin', sha: 'o', size: 20 * MBYTES, updatedAt: new Date() },
        {
          path: 'rest.bin',
          sha: 'r',
          size: 170 * MBYTES,
          updatedAt: new Date(),
        },
      ] as any);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [
            { path: 'big.bin', size: 5 * MBYTES, sha: 'n' },
            { path: 'new.bin', size: 10 * MBYTES, sha: 'x' },
          ],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
    });

    it('allows a small edit on a grandfathered Free site over the normal limit', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue({
        ...freeSite,
        storageAllowanceBytes: BigInt(1320 * MBYTES),
      } as any);
      vi.mocked(prisma.blob.findMany).mockResolvedValue([
        { path: 'note.md', sha: 'o', size: 1000, updatedAt: new Date() },
        {
          path: 'rest.bin',
          sha: 'r',
          size: 1200 * MBYTES,
          updatedAt: new Date(),
        },
      ] as any);
      vi.mocked(prisma.$queryRaw).mockResolvedValue([
        { total: BigInt(900 * MBYTES) },
      ]);

      const res = await POST(
        makeRequest({
          mode: 'merge',
          files: [{ path: 'note.md', size: 3048, sha: 'n' }],
        }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('keys the free pool on the site owner (warns, does not block)', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue({
        ...freeSite,
      } as any);
      vi.mocked(prisma.$queryRaw).mockResolvedValue([
        { total: BigInt(900 * MBYTES) },
      ]);
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const res = await POST(
        makeRequest({
          files: [0, 1, 2].map((i) => ({
            path: `f${i}.bin`,
            size: 50 * MBYTES,
            sha: `s${i}`,
          })),
        }),
        makeParams(SITE_ID),
      );

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(200);
    });

    it('does not block an MCP caller over the limit', async () => {
      vi.mocked(prisma.site.findUnique).mockResolvedValue(freeSite as any);
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const res = await POST(
        markMcpInternal(makeRequest({ files: THREE }), { userId: USER_ID }),
        makeParams(SITE_ID),
      );

      expect(res.status).toBe(200);
    });
  });
});

describe('POST /api/sites/id/[siteId]/sync editor access', () => {
  const editor = { userId: 'ed-1', role: 'ADMIN' as const };
  const site = (plan: string, members: { userId: string; role: string }[]) =>
    ({ id: SITE_ID, userId: 'owner-1', plan, members }) as any;
  const newFile = { files: [{ path: 'new.md', size: 100, sha: 'abc' }] };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.blob.findMany).mockResolvedValue([]);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ total: BigInt(0) }]);
    vi.mocked(prisma.publish.create).mockResolvedValue({
      id: PUBLISH_ID,
    } as any);
    vi.mocked(prisma.publish.findMany).mockResolvedValue([]);
    vi.mocked(prisma.publishFile.updateMany).mockResolvedValue({
      count: 0,
    } as any);
    vi.mocked(prisma.publishFile.createMany).mockResolvedValue({
      count: 0,
    } as any);
    vi.mocked(prisma.publishFile.findMany).mockResolvedValue([]);
    vi.mocked(validateAccessToken).mockResolvedValue(editor);
  });

  it('lets an editor of a Premium site sync and records who published', async () => {
    vi.mocked(prisma.site.findUnique).mockResolvedValue(
      site('PREMIUM', [editor]),
    );
    const res = await POST(makeRequest(newFile), makeParams(SITE_ID));
    expect(res.status).toBe(200);
    expect(prisma.publish.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: 'ed-1' }),
      }),
    );
  });

  it('refuses an editor of a FREE site with premium_required', async () => {
    vi.mocked(prisma.site.findUnique).mockResolvedValue(site('FREE', [editor]));
    const res = await POST(makeRequest(newFile), makeParams(SITE_ID));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('premium_required');
    expect(prisma.publish.create).not.toHaveBeenCalled();
  });

  it('refuses a removed editor with forbidden', async () => {
    vi.mocked(prisma.site.findUnique).mockResolvedValue(site('PREMIUM', []));
    const res = await POST(makeRequest(newFile), makeParams(SITE_ID));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('forbidden');
  });

  it('records a null publisher for a claim-token (anonymous) publish', async () => {
    const ANON_OWNER = '3f1c2b7a-1d2e-4f3a-9b4c-5d6e7f8a9b0c';
    vi.mocked(prisma.site.findUnique).mockResolvedValue({
      id: SITE_ID,
      userId: ANONYMOUS_USER_ID,
      anonymousOwnerId: ANON_OWNER,
      expiresAt: new Date(Date.now() + 86400000),
    } as any);
    const res = await POST(
      makeRequest(
        { files: [{ path: 'index.html', size: 10, sha: 'abc' }] },
        {
          headers: {
            Authorization: `Bearer ${generateSiteClaimToken(SITE_ID, ANON_OWNER)}`,
          },
        },
      ),
      makeParams(SITE_ID),
    );
    expect(res.status).toBe(200);
    expect(prisma.publish.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: null }),
      }),
    );
  });
});
