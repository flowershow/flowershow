// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks (must come before imports that depend on them) ──────────

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));

vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));

// `default` is the client lib/site-plans uses (the same client as ctx.db in
// production).
vi.mock('@/server/db', () => {
  const db: any = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    site: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    accountSubscription: { findUnique: vi.fn() },
    user: { findUnique: vi.fn().mockResolvedValue(null) },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { db: {}, default: db };
});

vi.mock('@/lib/stripe', () => ({ stripe: {} }));
vi.mock('@/lib/typesense', () => ({
  createSiteCollection: vi.fn(),
  deleteSiteCollection: vi.fn(),
}));
vi.mock('@/lib/site-create-limit', async (orig) => ({
  ...(await orig<typeof import('@/lib/site-create-limit')>()),
  siteCreateAllowed: vi.fn().mockResolvedValue(true),
}));
vi.mock('@/lib/new-account', () => ({ startedPublishing: vi.fn() }));
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/restricted-site-markers', () => ({
  setSiteRestricted: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/pr-previews/github', () => ({
  canPush: vi.fn(),
  getPreviewAccess: vi.fn(),
}));
vi.mock('@/lib/pr-previews/end-previews', () => ({
  endPreviews: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/lib/server-posthog', () => {
  const client = {
    capture: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  return { default: () => client, __esModule: true };
});
vi.mock('@/lib/domains', () => ({
  addDomainToVercel: vi.fn(),
  isReservedDomain: vi.fn(() => false),
  getDomainVariant: vi.fn((domain: string) =>
    domain.startsWith('www.') ? domain.slice(4) : `www.${domain}`,
  ),
  removeDomainAndVariantFromVercelProject: vi.fn(),
  validDomainRegex: /./,
}));
vi.mock('@/lib/github', () => ({
  checkIfBranchExists: vi.fn(),
  fetchGitHubRepoTree: vi.fn(),
}));
vi.mock('@/lib/github-site-source', async (orig) => ({
  ...(await orig<typeof import('@/lib/github-site-source')>()),
  checkRepoSource: vi.fn(),
}));
vi.mock('@/lib/running-sync', () => ({ isSyncRunning: vi.fn() }));
vi.mock('@/lib/cloudflare-worker', () => ({
  triggerGitHubSyncWorkflow: vi.fn(),
}));
vi.mock('@/lib/content-store', () => ({
  deleteProject: vi.fn(),
  fetchFile: vi.fn(),
  generatePresignedUploadUrl: vi.fn(async () => 'https://upload.test/x'),
}));

// ── Imports ───────────────────────────────────────────────────────

import { isDraft, tagIdentity } from '@flowershow/core';
import { visitorCookie } from '@/__tests__/helpers/site-identities';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { revalidateTag } from 'next/cache';
import { triggerGitHubSyncWorkflow } from '@/lib/cloudflare-worker';
import { checkRepoSource } from '@/lib/github-site-source';
import { isSyncRunning } from '@/lib/running-sync';
import { deleteProject, fetchFile } from '@/lib/content-store';
import { deleteSiteCollection } from '@/lib/typesense';
import { customCssVersion } from '@/lib/custom-css';
import { canPush } from '@/lib/pr-previews/github';
import { endPreviews } from '@/lib/pr-previews/end-previews';
import { setSiteRestricted } from '@/lib/restricted-site-markers';
import { startedPublishing } from '@/lib/new-account';
import { siteCreateAllowed } from '@/lib/site-create-limit';
import { appRouter } from '@/server/api/root';
import { checkIfBranchExists } from '@/lib/github';
import { SITE_UPDATE_KEY_ROLE, SiteUpdateKey } from '@/server/api/types';
import prisma from '@/server/db';

// ── Helpers ───────────────────────────────────────────────────────

/** Minimal blob factory */
function makeBlob(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'blob-1',
    siteId: 'site-1',
    path: 'README.md',
    appPath: '/',
    permalink: null,
    size: 100,
    sha: 'abc',
    metadata: { title: 'Test', publish: true },
    extension: 'md',
    width: null,
    height: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

/** Minimal site (as returned by site.findFirst with include: { user: true }) */
function makeSite(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'site-1',
    projectName: 'my-site',
    subdomain: 'my-site',
    ghRepository: 'user/repo',
    ghBranch: 'main',
    customDomain: null,
    customDomainLiveAt: null,
    rootDir: null,
    plan: 'FREE',
    enableComments: false,
    giscusRepoId: null,
    giscusCategoryId: null,
    enableSearch: false,
    enableRss: false,
    showSidebar: true,
    showBuiltWithButton: true,
    showRawLink: false,
    privacyMode: 'PUBLIC',
    syntaxMode: 'md',
    tokenVersion: 1,
    installationRepositoryId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    userId: 'user-1',
    isTemporary: false,
    expiresAt: null,
    anonymousOwnerId: null,
    installationRepository: null,
    members: [] as Array<{ userId: string }>,
    user: { id: 'user-1', username: 'testuser' },
    ...overrides,
  };
}

/**
 * Build a mock Prisma-like `db` object driven by a flat list of blobs.
 *
 * Queries are routed by inspecting the `where` argument rather than
 * relying on call order, so tests won't break if the implementation
 * reorders, adds, or removes internal queries.
 */
type MockPublish = {
  id: string;
  startedAt: Date;
  completedAt?: Date | null;
  legacy?: boolean;
};
type MockPublishFile = {
  publishId: string;
  path: string;
  status: 'uploading' | 'success' | 'error' | 'canceled' | 'expired';
  error?: string | null;
};
type MockLink = {
  siteId: string;
  sourceBlobId: string;
  targetBlobId: string | null;
};

/** Minimal link factory */
function makeLink(overrides: Partial<MockLink> = {}): MockLink {
  return {
    siteId: 'site-1',
    sourceBlobId: 'blob-1',
    targetBlobId: 'blob-2',
    ...overrides,
  };
}

type MockTag = {
  siteId: string;
  blobId: string;
  tag: string;
  identity: string;
  source: 'frontmatter' | 'inline';
};

/** Minimal tag factory; identity is folded from `tag` unless overridden. */
function makeTag(overrides: Partial<MockTag> = {}): MockTag {
  const tag = overrides.tag ?? 'book';
  return {
    siteId: 'site-1',
    blobId: 'blob-1',
    tag,
    identity: tagIdentity(tag),
    source: 'frontmatter',
    ...overrides,
  };
}

function createMockDb({
  blobs = [] as ReturnType<typeof makeBlob>[],
  site = makeSite(),
  publishes = [] as MockPublish[],
  publishFiles = [] as MockPublishFile[],
  links = [] as MockLink[],
  tags = [] as MockTag[],
}: {
  blobs?: ReturnType<typeof makeBlob>[];
  site?: ReturnType<typeof makeSite> | null;
  publishes?: MockPublish[];
  publishFiles?: MockPublishFile[];
  links?: MockLink[];
  tags?: MockTag[];
} = {}) {
  return {
    // Only draftBlobIds runs raw SQL by default: emulate it from the blobs
    $queryRaw: vi.fn(async (...args: any[]): Promise<any[]> => {
      const strings = args[0] as TemplateStringsArray;
      if (!strings.join('?').includes('SELECT "id" FROM "Blob"')) return [];
      return blobs
        .filter((b) => isDraft(b.metadata))
        .map((b) => ({ id: b.id }));
    }) as ReturnType<typeof vi.fn>,
    blob: {
      findFirst: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        return (
          blobs.find((b) => {
            if (w.siteId && b.siteId !== w.siteId) return false;
            if (w.permalink !== undefined && b.permalink !== w.permalink)
              return false;
            if (typeof w.path === 'string' && b.path !== w.path) return false;
            if (
              w.path?.not !== undefined &&
              typeof w.path.not === 'string' &&
              b.path === w.path.not
            )
              return false;
            if (w.path?.notIn && (w.path.notIn as string[]).includes(b.path))
              return false;
            if (w.appPath !== undefined) {
              const ap = w.appPath;
              if (ap !== null && typeof ap === 'object' && 'not' in ap) {
                if (ap.not === null && b.appPath === null) return false;
              } else if (b.appPath !== ap) {
                return false;
              }
            }
            if (w.extension?.in && !w.extension.in.includes(b.extension))
              return false;
            if (typeof w.extension === 'string' && b.extension !== w.extension)
              return false;
            if (w.updatedAt?.lt && !(b.updatedAt < w.updatedAt.lt))
              return false;
            return true;
          }) ?? null
        );
      }),
      findMany: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        const sel = args?.select;
        const matches = blobs.filter((b) => {
          if (w.siteId && b.siteId !== w.siteId) return false;
          if (w.id?.in && !(w.id.in as string[]).includes(b.id)) return false;
          if (
            w.path?.startsWith !== undefined &&
            !b.path.startsWith(w.path.startsWith)
          )
            return false;
          if (w.path?.notIn && (w.path.notIn as string[]).includes(b.path))
            return false;
          if (w.path?.in && !(w.path.in as string[]).includes(b.path))
            return false;
          if (w.extension?.in && !w.extension.in.includes(b.extension))
            return false;
          if (w.appPath !== undefined) {
            const ap = w.appPath;
            if (ap !== null && typeof ap === 'object' && 'not' in ap) {
              if (ap.not === null && b.appPath === null) return false;
            } else if (b.appPath !== ap) {
              return false;
            }
          }
          return true;
        });
        // If only `path` is selected, project down (used by siteFilePaths)
        if (sel && Object.keys(sel).length === 1 && sel.path) {
          return matches.map((b) => ({ path: b.path }));
        }
        return matches;
      }),
      aggregate: vi.fn(async () => {
        const dates = blobs.map((b) => b.updatedAt).filter(Boolean);
        return {
          _max: {
            updatedAt:
              dates.length > 0
                ? new Date(Math.max(...dates.map((d) => d.getTime())))
                : null,
          },
        };
      }),
    },
    site: {
      findFirst: vi.fn(async () => site),
      findUnique: vi.fn(async () => site),
      findMany: vi.fn(async () => (site ? [site] : [])),
    },
    publish: {
      findFirst: vi.fn(async () => {
        const sorted = [...publishes].sort(
          (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
        );
        const p = sorted[0];
        if (!p) return null;
        const errorFiles = publishFiles.filter(
          (f) => f.publishId === p.id && f.status === 'error',
        );
        return {
          ...p,
          completedAt: p.completedAt ?? null,
          legacy: p.legacy ?? false,
          files: errorFiles.slice(0, 1).map(() => ({ id: 'error-file' })),
        };
      }),
    },
    publishFile: {
      findMany: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        return publishFiles.filter(
          (f) => !w.publishId || f.publishId === w.publishId,
        );
      }),
      count: vi.fn(
        async (args: any) =>
          publishFiles.filter(
            (f) =>
              f.publishId === args.where.publishId &&
              args.where.status.in.includes(f.status),
          ).length,
      ),
    },
    link: {
      findMany: vi.fn(async (args: any) => {
        const w = args?.where ?? {};

        let results = links.filter((l) => {
          if (w.siteId && l.siteId !== w.siteId) return false;
          if (w.targetBlobId?.not === null && l.targetBlobId === null)
            return false;
          // targetBlobId: X  (backlinks query)
          if (
            typeof w.targetBlobId === 'string' &&
            l.targetBlobId !== w.targetBlobId
          )
            return false;
          return true;
        });

        // OR: [{ sourceBlobId: X }, { targetBlobId: X }]  (direct-links query)
        if (w.OR) {
          results = results.filter((l) =>
            (w.OR as any[]).some((cond) => {
              if (
                'sourceBlobId' in cond &&
                l.sourceBlobId !== cond.sourceBlobId
              )
                return false;
              if (
                'targetBlobId' in cond &&
                l.targetBlobId !== cond.targetBlobId
              )
                return false;
              return true;
            }),
          );
        }

        // sourceBlobId: { in: [...] }  (inter-links query)
        if (w.sourceBlobId?.in) {
          results = results.filter((l) =>
            (w.sourceBlobId.in as string[]).includes(l.sourceBlobId),
          );
        }

        // AND: [{ targetBlobId: { in: [...] } }]  (inter-links query)
        if (w.AND) {
          for (const cond of w.AND as any[]) {
            if (cond.targetBlobId?.in) {
              results = results.filter((l) =>
                (cond.targetBlobId.in as string[]).includes(
                  l.targetBlobId as string,
                ),
              );
            }
          }
        }

        // Emulate distinct: ['sourceBlobId', 'targetBlobId']
        const seen = new Set<string>();
        results = results.filter((l) => {
          const key = `${l.sourceBlobId}|${l.targetBlobId}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });

        // getBacklinks selects the joined source blob
        if (args?.select?.sourceBlob) {
          return results
            .map((l) => blobs.find((b) => b.id === l.sourceBlobId))
            .filter((b) => b !== undefined)
            .map((b) => ({
              sourceBlob: {
                path: b.path,
                appPath: b.appPath,
                metadata: b.metadata,
              },
            }));
        }
        return results;
      }),
    },
    tag: {
      findMany: vi.fn(async (args: any) => {
        const w = args?.where ?? {};
        const sel = args?.select;

        let results = tags.filter((t) => {
          if (w.siteId && t.siteId !== w.siteId) return false;
          // getPagesByTag: OR of exact identity + descendant prefix.
          if (w.OR) {
            return (w.OR as any[]).some((cond) => {
              if (typeof cond.identity === 'string')
                return t.identity === cond.identity;
              if (cond.identity?.startsWith !== undefined)
                return t.identity.startsWith(cond.identity.startsWith);
              return false;
            });
          }
          return true;
        });

        // Emulate distinct: ['blobId']
        if ((args?.distinct as string[] | undefined)?.includes('blobId')) {
          const seen = new Set<string>();
          results = results.filter((t) => {
            if (seen.has(t.blobId)) return false;
            seen.add(t.blobId);
            return true;
          });
        }

        // getPagesByTag selects the joined blob; getTagIndex selects scalars.
        if (sel?.blob) {
          return results.map((t) => {
            const b = blobs.find((bl) => bl.id === t.blobId);
            return {
              blob: b
                ? {
                    path: b.path,
                    appPath: b.appPath,
                    permalink: b.permalink,
                    metadata: b.metadata,
                  }
                : null,
            };
          });
        }
        return results.map((t) => ({
          tag: t.tag,
          identity: t.identity,
          blobId: t.blobId,
        }));
      }),
    },
  };
}

function createCaller(mockDb: ReturnType<typeof createMockDb>) {
  return appRouter.createCaller({
    session: null,
    db: mockDb as any,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

function createCallerAs(
  mockDb: ReturnType<typeof createMockDb>,
  userId: string,
) {
  return appRouter.createCaller({
    session: { user: { id: userId }, expires: '' } as any,
    db: mockDb as any,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

const sharedSite = (plan: 'FREE' | 'PREMIUM' = 'PREMIUM') =>
  makeSite({ plan, members: [{ userId: 'admin-1', role: 'ADMIN' }] });

/** A Premium site with one publishing-only member, `editor-2` (role EDITOR). */
const editorSite = () =>
  makeSite({
    plan: 'PREMIUM',
    members: [{ userId: 'editor-2', role: 'EDITOR' }],
  });

function createAuthenticatedCaller(mockDb: ReturnType<typeof createMockDb>) {
  return appRouter.createCaller({
    session: { user: { id: 'user-1' }, expires: '' } as any,
    db: mockDb as any,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

/**
 * A signed-in caller on the cloud host. hasSiteAccess identifies readers of a
 * restricted site with getSiteViewer, which uses the account session only on
 * an app host and loads the role through the default prisma client.
 */
function createCloudCallerAs(
  mockDb: ReturnType<typeof createMockDb>,
  userId: string,
  site: ReturnType<typeof makeSite>,
) {
  vi.mocked((prisma as any).site.findUnique).mockResolvedValue(site);
  return appRouter.createCaller({
    session: { user: { id: userId }, expires: '' } as any,
    db: mockDb as any,
    headers: new Headers({ host: 'cloud.test.localhost' }),
    siteViewerCache: new Map(),
  });
}

// createCloudCallerAs stubs the module-level prisma site.findUnique; reset it
// so a stubbed row never leaks into a later test.
beforeEach(() => {
  vi.mocked((prisma as any).site.findUnique).mockReset();
});

// ── Tests ─────────────────────────────────────────────────────────

describe('site.getBlob', () => {
  describe('index.md vs README.md precedence', () => {
    it('prefers index.md over README.md at the root', async () => {
      const blobs = [
        makeBlob({ id: 'readme-blob', path: 'README.md', appPath: '/' }),
        makeBlob({ id: 'index-blob', path: 'index.md', appPath: '/' }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('index-blob');
      expect(result.path).toBe('index.md');
    });

    it('prefers index.md over README.md in a subdirectory', async () => {
      const blobs = [
        makeBlob({
          id: 'blog-readme',
          path: 'blog/README.md',
          appPath: 'blog',
        }),
        makeBlob({
          id: 'blog-index',
          path: 'blog/index.md',
          appPath: 'blog',
        }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: 'blog',
      });

      expect(result.id).toBe('blog-index');
      expect(result.path).toBe('blog/index.md');
    });

    it('prefers index.mdx over README.md', async () => {
      const blobs = [
        makeBlob({ id: 'readme-blob', path: 'README.md', appPath: '/' }),
        makeBlob({
          id: 'index-mdx',
          path: 'index.mdx',
          appPath: '/',
          extension: 'mdx',
        }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('index-mdx');
      expect(result.path).toBe('index.mdx');
    });

    it('returns README.md when no index.md exists', async () => {
      const blobs = [
        makeBlob({ id: 'readme-blob', path: 'README.md', appPath: '/' }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('readme-blob');
      expect(result.path).toBe('README.md');
    });
  });

  describe('permalink lookup', () => {
    it('finds blob by permalink before trying appPath', async () => {
      const blobs = [
        makeBlob({
          id: 'permalink-blob',
          path: 'some/deep/page.md',
          appPath: '/some/deep/page',
          permalink: '/my-page',
        }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/my-page',
      });

      expect(result.id).toBe('permalink-blob');
    });
  });

  describe('home page fallback', () => {
    it('never serves the custom 404 page as the home page', async () => {
      const blobs = [
        makeBlob({ id: 'lost', path: '404.md', appPath: '/404' }),
        makeBlob({ id: 'about', path: 'about.md', appPath: '/about' }),
      ];
      const caller = createCaller(createMockDb({ blobs }));

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('about');
    });

    it('falls back to first md/mdx blob when slug is / and no appPath match', async () => {
      const blobs = [
        makeBlob({
          id: 'fallback-blob',
          path: 'about.md',
          appPath: 'about',
        }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('fallback-blob');
    });

    it('skips the reserved _footer.html and _navbar.html in the first-html fallback', async () => {
      // Reserved files sort before lowercase names, so they are listed first.
      const blobs = [
        makeBlob({
          id: 'footer',
          path: '_footer.html',
          appPath: null,
          metadata: null,
          extension: 'html',
        }),
        makeBlob({
          id: 'navbar',
          path: '_navbar.html',
          appPath: null,
          metadata: null,
          extension: 'html',
        }),
        makeBlob({
          id: 'html-blob',
          path: 'page.html',
          appPath: null,
          metadata: null,
          extension: 'html',
        }),
      ];
      const caller = createCaller(createMockDb({ blobs }));

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('html-blob');
    });

    it('404s the home page when _footer.html is the only html file', async () => {
      const blobs = [
        makeBlob({
          id: 'footer',
          path: '_footer.html',
          appPath: null,
          metadata: null,
          extension: 'html',
        }),
      ];
      const caller = createCaller(createMockDb({ blobs }));

      await expect(
        caller.site.getBlob({ siteId: 'site-1', slug: '/' }),
      ).rejects.toThrow('Page not found');
    });

    it('a root _footer.md is an ordinary page and can be the md fallback', async () => {
      const blobs = [
        makeBlob({ id: 'footer-md', path: '_footer.md', appPath: '/_footer' }),
      ];
      const caller = createCaller(createMockDb({ blobs }));

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/',
      });

      expect(result.id).toBe('footer-md');
    });

    it('throws NOT_FOUND when no blobs exist at all', async () => {
      const db = createMockDb({ blobs: [] });
      const caller = createCaller(db);

      await expect(
        caller.site.getBlob({ siteId: 'site-1', slug: '/' }),
      ).rejects.toThrow('Page not found');
    });
  });

  describe('reserved site-chrome files', () => {
    it('serves a root _footer.md as a normal page at /_footer', async () => {
      const blobs = [
        makeBlob({ id: 'footer-md', path: '_footer.md', appPath: '/_footer' }),
      ];
      const caller = createCaller(createMockDb({ blobs }));

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/_footer',
      });
      expect(result.id).toBe('footer-md');
    });
  });

  describe('single candidate', () => {
    it('returns the only appPath candidate without filtering', async () => {
      const blobs = [
        makeBlob({ id: 'only-blob', path: 'guide.md', appPath: 'guide' }),
      ];
      const db = createMockDb({ blobs });
      const caller = createCaller(db);

      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: 'guide',
      });

      expect(result.id).toBe('only-blob');
    });
  });

  describe('changelog alias and folder precedence', () => {
    it('serves CHANGELOG.md at /changelog', async () => {
      const blobs = [
        makeBlob({ id: 'cl', path: 'CHANGELOG.md', appPath: '/CHANGELOG' }),
      ];
      const caller = createCaller(createMockDb({ blobs }));
      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/changelog',
      });
      expect(result.id).toBe('cl');
    });

    it('serves a nested CHANGELOG.md at <dir>/changelog', async () => {
      const blobs = [
        makeBlob({
          id: 'cli-cl',
          path: 'packages/cli/CHANGELOG.md',
          appPath: '/packages/cli/CHANGELOG',
        }),
      ];
      const caller = createCaller(createMockDb({ blobs }));
      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/packages/cli/changelog',
      });
      expect(result.id).toBe('cli-cl');
    });

    it('does not alias when a changelog/ folder with entries exists', async () => {
      const blobs = [
        makeBlob({ id: 'cl', path: 'CHANGELOG.md', appPath: '/CHANGELOG' }),
        makeBlob({
          id: 'entry',
          path: 'changelog/2026-01-01-a.md',
          appPath: '/changelog/2026-01-01-a',
        }),
      ];
      const caller = createCaller(createMockDb({ blobs }));
      await expect(
        caller.site.getBlob({ siteId: 'site-1', slug: '/changelog' }),
      ).rejects.toThrow('Page not found');
    });

    it('prefers changelog/README.md over changelog.md on the same appPath', async () => {
      const blobs = [
        makeBlob({ id: 'file', path: 'changelog.md', appPath: '/changelog' }),
        makeBlob({
          id: 'readme',
          path: 'changelog/README.md',
          appPath: '/changelog',
        }),
      ];
      const caller = createCaller(createMockDb({ blobs }));
      const result = await caller.site.getBlob({
        siteId: 'site-1',
        slug: '/changelog',
      });
      expect(result.id).toBe('readme');
    });

    it('drops changelog.md when a README-less changelog/ folder exists', async () => {
      const blobs = [
        makeBlob({ id: 'file', path: 'changelog.md', appPath: '/changelog' }),
        makeBlob({
          id: 'entry',
          path: 'changelog/2026-01-01-a.md',
          appPath: '/changelog/2026-01-01-a',
        }),
      ];
      const caller = createCaller(createMockDb({ blobs }));
      await expect(
        caller.site.getBlob({ siteId: 'site-1', slug: '/changelog' }),
      ).rejects.toThrow('Page not found');
    });

    it('does not alias other slugs', async () => {
      const blobs = [
        makeBlob({ id: 'cl', path: 'CHANGELOG.md', appPath: '/CHANGELOG' }),
      ];
      const caller = createCaller(createMockDb({ blobs }));
      await expect(
        caller.site.getBlob({ siteId: 'site-1', slug: '/history' }),
      ).rejects.toThrow('Page not found');
    });
  });

  describe('frontmatter links', () => {
    const readsAllPaths = (db: ReturnType<typeof createMockDb>) =>
      vi
        .mocked(db.blob.findMany)
        .mock.calls.some(([args]: any[]) => args?.select?.path === true);

    it('resolves a wiki-link image and cta to the matched site file', async () => {
      const blobs = [
        makeBlob({
          id: 'page',
          path: 'about.md',
          appPath: 'about',
          metadata: {
            title: 'About',
            image: '[[shot.png]]',
            cta: [{ href: '[[docs/intro]]', label: 'Start' }],
          },
        }),
        makeBlob({
          id: 'img',
          path: 'assets/shot.png',
          appPath: null,
          extension: 'png',
          metadata: null,
        }),
        makeBlob({ id: 'intro', path: 'docs/intro.md', appPath: 'docs/intro' }),
      ];
      const db = createMockDb({ blobs });
      const result = await createCaller(db).site.getBlob({
        siteId: 'site-1',
        slug: 'about',
      });

      const metadata = result.metadata as any;
      expect(metadata.image).toContain('assets/shot.png');
      expect(metadata.image).not.toContain('[[');
      expect(metadata.cta[0].href).toContain('docs/intro');
      expect(metadata.cta[0].href).not.toContain('[[');
    });

    it("does not read the site's whole path list without wiki links", async () => {
      const blobs = [
        makeBlob({
          id: 'page',
          path: 'about.md',
          appPath: 'about',
          metadata: { title: 'About', image: '/assets/shot.png' },
        }),
      ];
      const db = createMockDb({ blobs });
      const result = await createCaller(db).site.getBlob({
        siteId: 'site-1',
        slug: 'about',
      });

      expect((result.metadata as any).image).toContain('/assets/shot.png');
      expect(readsAllPaths(db)).toBe(false);
    });
  });
});

describe('site.getListComponentItems', () => {
  it('excludes non-page markdown (null app_path) but not a root _footer.md', async () => {
    const db = createMockDb({ blobs: [] }) as ReturnType<
      typeof createMockDb
    > & { $queryRaw: ReturnType<typeof vi.fn> };
    db.$queryRaw = vi.fn(async () => [
      {
        path: 'a.md',
        app_path: '/a',
        permalink: null,
        metadata: { title: 'A' },
      },
    ]);
    const caller = createCaller(db);

    const result = await caller.site.getListComponentItems({
      siteId: 'site-1',
      dir: '/',
      slots: {},
    });

    expect(result.items).toEqual([{ url: '/a', metadata: { title: 'A' } }]);
    const [strings, ...values] = db.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const text = strings.join('?').replace(/\s+/g, ' ');
    expect(text).toContain('"app_path" IS NOT NULL');
    expect(values).not.toContain('_footer.md');
  });

  it('excludes pages with publish: false in SQL', async () => {
    const db = createMockDb({ blobs: [] }) as ReturnType<
      typeof createMockDb
    > & { $queryRaw: ReturnType<typeof vi.fn> };
    db.$queryRaw = vi.fn(async () => []);
    const caller = createCaller(db);
    await caller.site.getListComponentItems({
      siteId: 'site-1',
      dir: '/blog',
      slots: {},
    });
    const [strings] = db.$queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(strings.join('?').replace(/\s+/g, ' ')).toContain(
      `("metadata"->>'publish') IS DISTINCT FROM 'false'`,
    );
  });

  it('excludes draft: true pages in SQL', async () => {
    const db = createMockDb({ blobs: [] });
    db.$queryRaw = vi.fn(async () => []);
    const caller = createCaller(db);
    await caller.site.getListComponentItems({
      siteId: 'site-1',
      dir: '/blog',
      slots: {},
    });
    const [strings, ...values] = db.$queryRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const { sql } = Prisma.sql(strings, ...values);
    expect(sql).toContain(
      `lower(btrim("metadata"->>'draft', E' \\t\\r\\n')) IS DISTINCT FROM 'true'`,
    );
  });
});

describe('site.getLatestPublishState', () => {
  it('returns isUnpublished when no Publish records exist, regardless of site age', async () => {
    const db = createMockDb({
      publishes: [],
      publishFiles: [],
      // Brand-new site (just created) with no Publish records and no blobs
      site: makeSite({ createdAt: new Date() }),
    });
    const caller = createAuthenticatedCaller(db);

    const result = await caller.site.getLatestPublishState({ id: 'site-1' });

    expect(result.isUnpublished).toBe(true);
    expect(result.isInProgress).toBe(false);
    expect(result.lastPublishedAt).toBeNull();
    expect(result.hasLiveContent).toBe(false);
  });

  it('returns isInProgress when completedAt is null', async () => {
    const startedAt = new Date('2026-05-01T10:00:00Z');
    const db = createMockDb({
      publishes: [{ id: 'pub-1', startedAt, completedAt: null }],
      publishFiles: [],
    });
    const caller = createAuthenticatedCaller(db);

    const result = await caller.site.getLatestPublishState({ id: 'site-1' });

    expect(result.isInProgress).toBe(true);
    expect(result.isUnpublished).toBe(false);
    expect(result.lastPublishedAt).toEqual(startedAt);
  });

  it('has no live content during the first publish (no pre-existing blobs)', async () => {
    const startedAt = new Date('2026-05-01T10:00:00Z');
    const db = createMockDb({
      publishes: [{ id: 'pub-1', startedAt, completedAt: null }],
      publishFiles: [],
      // Blobs written by the in-progress publish carry a newer updatedAt
      blobs: [makeBlob({ updatedAt: new Date('2026-05-01T10:00:30Z') })],
    });
    const caller = createAuthenticatedCaller(db);

    const result = await caller.site.getLatestPublishState({ id: 'site-1' });

    expect(result.isInProgress).toBe(true);
    expect(result.hasLiveContent).toBe(false);
  });

  it('keeps live content during a re-publish (blobs predate the publish)', async () => {
    const startedAt = new Date('2026-05-02T10:00:00Z');
    const db = createMockDb({
      publishes: [{ id: 'pub-2', startedAt, completedAt: null }],
      publishFiles: [],
      // Content from an earlier publish is still served
      blobs: [makeBlob({ updatedAt: new Date('2026-05-01T10:00:00Z') })],
    });
    const caller = createAuthenticatedCaller(db);

    const result = await caller.site.getLatestPublishState({ id: 'site-1' });

    expect(result.isInProgress).toBe(true);
    expect(result.hasLiveContent).toBe(true);
  });

  it('returns complete when completedAt is set', async () => {
    const startedAt = new Date('2026-05-01T10:00:00Z');
    const completedAt = new Date('2026-05-01T10:01:00Z');
    const db = createMockDb({
      publishes: [{ id: 'pub-1', startedAt, completedAt }],
      publishFiles: [
        { publishId: 'pub-1', path: 'index.md', status: 'success' },
        { publishId: 'pub-1', path: 'page.md', status: 'success' },
      ],
    });
    const caller = createAuthenticatedCaller(db);

    const result = await caller.site.getLatestPublishState({ id: 'site-1' });

    expect(result.isInProgress).toBe(false);
    expect(result.isUnpublished).toBe(false);
    expect(result.lastPublishedAt).toEqual(completedAt);
    expect(result.hasLiveContent).toBe(true);
    expect(result.failedFiles).toBe(0);
  });

  it('counts the files that failed in the latest publish only', async () => {
    const db = createMockDb({
      publishes: [
        {
          id: 'pub-1',
          startedAt: new Date('2026-05-01T10:00:00Z'),
          completedAt: new Date('2026-05-01T10:01:00Z'),
        },
        {
          id: 'pub-2',
          startedAt: new Date('2026-05-02T10:00:00Z'),
          completedAt: new Date('2026-05-02T10:01:00Z'),
        },
      ],
      publishFiles: [
        { publishId: 'pub-1', path: 'old.md', status: 'error' },
        { publishId: 'pub-2', path: 'a.md', status: 'error' },
        { publishId: 'pub-2', path: 'b.md', status: 'expired' },
        { publishId: 'pub-2', path: 'c.md', status: 'canceled' },
        { publishId: 'pub-2', path: 'd.md', status: 'success' },
      ],
    });

    const result = await createAuthenticatedCaller(
      db,
    ).site.getLatestPublishState({ id: 'site-1' });

    expect(result.failedFiles).toBe(2);
  });
});

describe('site.getGraphData', () => {
  it('includes the focal blob as a node', async () => {
    const blobs = [makeBlob({ id: 'focal', appPath: '/focal' })];
    const db = createMockDb({ blobs, links: [] });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    expect(result.nodes.map((n) => n.id)).toContain('focal');
  });

  it('includes directly linked blobs as nodes', async () => {
    const blobs = [
      makeBlob({ id: 'focal', appPath: '/focal' }),
      makeBlob({ id: 'neighbor', appPath: '/neighbor' }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'neighbor' }),
    ];
    const db = createMockDb({ blobs, links });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    const nodeIds = result.nodes.map((n) => n.id);
    expect(nodeIds).toContain('focal');
    expect(nodeIds).toContain('neighbor');
  });

  it('returns direct links between the focal blob and its neighbors', async () => {
    const blobs = [
      makeBlob({ id: 'focal', appPath: '/focal' }),
      makeBlob({ id: 'neighbor', appPath: '/neighbor' }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'neighbor' }),
    ];
    const db = createMockDb({ blobs, links });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    expect(result.links).toContainEqual({
      source: 'focal',
      target: 'neighbor',
    });
  });

  it('returns inter-links between neighbor blobs', async () => {
    const blobs = [
      makeBlob({ id: 'focal', appPath: '/focal' }),
      makeBlob({ id: 'a', appPath: '/a' }),
      makeBlob({ id: 'b', appPath: '/b' }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'a' }),
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'b' }),
      makeLink({ sourceBlobId: 'a', targetBlobId: 'b' }),
    ];
    const db = createMockDb({ blobs, links });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    expect(result.links).toContainEqual({ source: 'a', target: 'b' });
  });

  it('excludes blobs with no appPath from nodes', async () => {
    const blobs = [
      makeBlob({ id: 'focal', appPath: '/focal' }),
      makeBlob({ id: 'no-path', appPath: null }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'no-path' }),
    ];
    const db = createMockDb({ blobs, links });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    expect(result.nodes.map((n) => n.id)).not.toContain('no-path');
  });

  it('excludes links whose source or target has no appPath', async () => {
    const blobs = [
      makeBlob({ id: 'focal', appPath: '/focal' }),
      makeBlob({ id: 'a', appPath: '/a' }),
      makeBlob({ id: 'no-path', appPath: null }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'a' }),
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'no-path' }),
      makeLink({ sourceBlobId: 'a', targetBlobId: 'no-path' }),
    ];
    const db = createMockDb({ blobs, links });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    const linkEndpoints = result.links.flatMap((l) => [l.source, l.target]);
    expect(linkEndpoints).not.toContain('no-path');
  });

  it('does not return duplicate links', async () => {
    const blobs = [
      makeBlob({ id: 'focal', appPath: '/focal' }),
      makeBlob({ id: 'neighbor', appPath: '/neighbor' }),
    ];
    // focal→neighbor is a direct link and also an inter-link (both are neighbors)
    const links = [
      makeLink({ sourceBlobId: 'focal', targetBlobId: 'neighbor' }),
    ];
    const db = createMockDb({ blobs, links });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    const focalToNeighbor = result.links.filter(
      (l) => l.source === 'focal' && l.target === 'neighbor',
    );
    expect(focalToNeighbor).toHaveLength(1);
  });

  it('exposes title from blob metadata', async () => {
    const blobs = [
      makeBlob({
        id: 'focal',
        appPath: '/focal',
        metadata: { title: 'My Page' },
      }),
    ];
    const db = createMockDb({ blobs, links: [] });
    const caller = createCaller(db);

    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    const node = result.nodes.find((n) => n.id === 'focal');
    expect(node?.title).toBe('My Page');
  });

  it('throws UNAUTHORIZED for a PASSWORD-protected site when no token is provided', async () => {
    const db = createMockDb({
      site: makeSite({ privacyMode: 'PASSWORD', tokenVersion: 1 }),
    });
    const caller = createCaller(db);

    await expect(
      caller.site.getGraphData({ siteId: 'site-1', blobId: 'focal' }),
    ).rejects.toThrow('Site access required');
  });
});

describe('site.getBacklinks', () => {
  it('lists published pages that link here, with their titles', async () => {
    const blobs = [
      makeBlob({ id: 'target', appPath: '/target' }),
      makeBlob({
        id: 'source',
        appPath: '/source',
        metadata: { title: 'Source Page' },
      }),
      // the custom 404 page is never advertised
      makeBlob({ id: 'lost', path: '404.md', appPath: '/404' }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'source', targetBlobId: 'target' }),
      makeLink({ sourceBlobId: 'lost', targetBlobId: 'target' }),
    ];
    const caller = createCaller(createMockDb({ blobs, links }));

    const result = await caller.site.getBacklinks({
      siteId: 'site-1',
      blobId: 'target',
    });

    expect(result).toEqual([{ appPath: '/source', title: 'Source Page' }]);
  });

  it('leaves out draft pages, so their titles never show', async () => {
    const blobs = [
      makeBlob({ id: 'target', appPath: '/target' }),
      makeBlob({
        id: 'secret',
        appPath: '/secret',
        metadata: { title: 'Secret Draft', draft: true },
      }),
    ];
    const links = [
      makeLink({ sourceBlobId: 'secret', targetBlobId: 'target' }),
    ];
    const caller = createCaller(createMockDb({ blobs, links }));

    const result = await caller.site.getBacklinks({
      siteId: 'site-1',
      blobId: 'target',
    });

    expect(result).toEqual([]);
  });
});

describe('site.getGraphData drafts', () => {
  const blobs = [
    makeBlob({ id: 'focal', appPath: '/focal' }),
    makeBlob({
      id: 'secret',
      appPath: '/secret',
      metadata: { title: 'Secret Draft', draft: 'true' },
    }),
  ];
  const links = [
    makeLink({ sourceBlobId: 'focal', targetBlobId: 'secret' }),
    makeLink({ sourceBlobId: 'secret', targetBlobId: 'focal' }),
  ];

  it('leaves draft pages out of the local graph', async () => {
    const caller = createCaller(createMockDb({ blobs, links }));
    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'focal',
    });

    expect(result.nodes.map((n) => n.id)).toEqual(['focal']);
    expect(result.links).toEqual([]);
  });

  it('leaves draft pages out of the global graph', async () => {
    const caller = createCaller(createMockDb({ blobs, links }));
    const result = await caller.site.getGraphData({ siteId: 'site-1' });

    expect(result.nodes.map((n) => n.id)).toEqual(['focal']);
    expect(result.links).toEqual([]);
  });

  it('keeps a draft focal page in its own local graph', async () => {
    const caller = createCaller(createMockDb({ blobs, links }));
    const result = await caller.site.getGraphData({
      siteId: 'site-1',
      blobId: 'secret',
    });

    expect(result.nodes.map((n) => n.id).sort()).toEqual(['focal', 'secret']);
  });
});

describe('site.getSiteTree', () => {
  // Regression: clearing the "Sidebar Paths" / "Content Hide" field in the
  // dashboard persists `null` (not `undefined`) into configJson — deepMerge
  // keeps null. That null used to flow into these inputs and fail the
  // `z.array(...).optional()` validation, so the query threw and the page
  // swallowed it into an empty (effectively hidden) sidebar. Null must be
  // treated the same as "unset": no filtering, full tree.
  it('accepts null paths/contentHide and returns the full, unfiltered tree', async () => {
    const blobs = [
      makeBlob({ id: 'a', path: 'docs/one.md', appPath: '/docs/one' }),
      makeBlob({ id: 'b', path: 'blog/two.md', appPath: '/blog/two' }),
    ];
    const db = createMockDb({ blobs });
    const caller = createCaller(db);

    const tree = await caller.site.getSiteTree({
      siteId: 'site-1',
      paths: null,
      contentHide: null,
    });

    const names = tree.map((n) => n.name);
    expect(names).toContain('docs');
    expect(names).toContain('blog');
  });

  it('omits the reserved root _footer.html and _navbar.html but keeps other html and _footer.md', async () => {
    const blobs = [
      makeBlob({
        id: 'footer',
        path: '_footer.html',
        appPath: null,
        metadata: null,
        extension: 'html',
      }),
      makeBlob({
        id: 'navbar',
        path: '_navbar.html',
        appPath: null,
        metadata: null,
        extension: 'html',
      }),
      makeBlob({
        id: 'nested-footer',
        path: 'notes/_footer.html',
        appPath: null,
        metadata: null,
        extension: 'html',
      }),
      makeBlob({
        id: 'landing',
        path: 'landing.html',
        appPath: null,
        metadata: null,
        extension: 'html',
      }),
      makeBlob({ id: 'footer-md', path: '_footer.md', appPath: '/_footer' }),
    ];
    const caller = createCaller(createMockDb({ blobs }));

    const tree = await caller.site.getSiteTree({ siteId: 'site-1' });
    const serialized = JSON.stringify(tree);

    expect(serialized).not.toContain('"path":"_footer.html"');
    expect(serialized).not.toContain('"path":"_navbar.html"');
    expect(serialized).toContain('"path":"notes/_footer.html"');
    expect(serialized).toContain('"path":"landing.html"');
    expect(serialized).toContain('"path":"_footer.md"');
  });
});

// Read paths that expose a PASSWORD-protected site's structure/metadata must
// enforce the password gate, not just the page-body paths.
describe('site read-path authorization', () => {
  const passwordSite = () =>
    makeSite({ privacyMode: 'PASSWORD', tokenVersion: 1 });

  const blobs = () => [
    makeBlob({
      id: 'secret-1',
      path: 'secret/plan.md',
      appPath: '/secret/plan',
      permalink: '/roadmap',
      metadata: { title: 'Secret roadmap', publish: true },
    }),
  ];

  it('getSiteTree throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(caller.site.getSiteTree({ siteId: 'site-1' })).rejects.toThrow(
      'Site access required',
    );
  });

  it('getPermalinksMapping throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getPermalinksMapping({ siteId: 'site-1' }),
    ).rejects.toThrow('Site access required');
  });

  it('getPermalinks throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getPermalinks({ siteId: 'site-1' }),
    ).rejects.toThrow('Site access required');
  });

  it('getAllBlobPaths throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getAllBlobPaths({ siteId: 'site-1' }),
    ).rejects.toThrow('Site access required');
  });

  it('getConfig throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(caller.site.getConfig({ siteId: 'site-1' })).rejects.toThrow(
      'Site access required',
    );
  });

  it('getCustomStylesheet throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getCustomStylesheet({ siteId: 'site-1' }),
    ).rejects.toThrow('Site access required');
  });

  it('getSiteChromeFile throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getSiteChromeFile({ siteId: 'site-1', path: '_footer.html' }),
    ).rejects.toThrow('Site access required');
  });

  it('getAuthors throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getAuthors({ siteId: 'site-1', authors: ['alice'] }),
    ).rejects.toThrow('Site access required');
  });

  it('getImageDimensionsMap throws UNAUTHORIZED for a PASSWORD site with no token', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    await expect(
      caller.site.getImageDimensionsMap({ siteId: 'site-1' }),
    ).rejects.toThrow('Site access required');
  });

  it('getSiteBranding stays public for a PASSWORD site (login page needs it)', async () => {
    const db = createMockDb({ site: passwordSite(), blobs: blobs() });
    const caller = createCaller(db);

    // Must NOT throw — the per-site login page renders before auth.
    await expect(
      caller.site.getSiteBranding({ siteId: 'site-1' }),
    ).resolves.not.toThrow();
  });

  it('still serves structure for PUBLIC sites without a token', async () => {
    const db = createMockDb({ blobs: blobs() });
    const caller = createCaller(db);

    const paths = await caller.site.getAllBlobPaths({ siteId: 'site-1' });
    expect(paths).toContain('/secret/plan.md');
  });

  it('serves structure to the site owner even for a PASSWORD site', async () => {
    const site = passwordSite();
    const db = createMockDb({ site, blobs: blobs() });
    const caller = createCloudCallerAs(db, 'user-1', site);

    const paths = await caller.site.getAllBlobPaths({ siteId: 'site-1' });
    expect(paths).toContain('/secret/plan.md');
  });
});

// MEMBERS: only readers get in. The visitor password cookie never admits, an
// account that is not a member never admits, and a viewer always does.
describe('site read-path authorization on a MEMBERS site', () => {
  const membersSite = () =>
    makeSite({
      privacyMode: 'MEMBERS',
      plan: 'PREMIUM',
      tokenVersion: 1,
      members: [{ userId: 'viewer-1', role: 'VIEWER' }],
    });

  const membersBlobs = () => [
    makeBlob({
      id: 'secret-1',
      path: 'secret/plan.md',
      appPath: '/secret/plan',
      metadata: { title: 'Secret roadmap', publish: true, tags: ['x'] },
      // getBlobContent reads the access fields through the blob's site.
      site: {
        privacyMode: 'MEMBERS',
        tokenVersion: 1,
        userId: 'user-1',
      },
    }),
  ];

  type Caller = ReturnType<typeof createCaller>;
  // Every public read that self-enforces access (assertSiteAccess).
  const READS: Record<string, (c: Caller) => Promise<unknown>> = {
    getCustomStylesheet: (c) =>
      c.site.getCustomStylesheet({ siteId: 'site-1' }),
    getSiteChromeFile: (c) =>
      c.site.getSiteChromeFile({ siteId: 'site-1', path: '_footer.html' }),
    getConfig: (c) => c.site.getConfig({ siteId: 'site-1' }),
    getSiteTree: (c) => c.site.getSiteTree({ siteId: 'site-1' }),
    getListComponentItems: (c) =>
      c.site.getListComponentItems({ siteId: 'site-1', dir: '/secret' }),
    getChangelogEntries: (c) =>
      c.site.getChangelogEntries({ siteId: 'site-1', dir: '/secret' }),
    getBlob: (c) => c.site.getBlob({ siteId: 'site-1', slug: '/secret/plan' }),
    getBlobByPath: (c) =>
      c.site.getBlobByPath({ siteId: 'site-1', path: 'secret/plan.md' }),
    getBlobContent: (c) => c.site.getBlobContent({ id: 'secret-1' }),
    getAuthors: (c) => c.site.getAuthors({ siteId: 'site-1', authors: ['a'] }),
    getPermalinksMapping: (c) =>
      c.site.getPermalinksMapping({ siteId: 'site-1' }),
    getPermalinks: (c) => c.site.getPermalinks({ siteId: 'site-1' }),
    getAllBlobPaths: (c) => c.site.getAllBlobPaths({ siteId: 'site-1' }),
    getImageDimensionsMap: (c) =>
      c.site.getImageDimensionsMap({ siteId: 'site-1' }),
    getBacklinks: (c) =>
      c.site.getBacklinks({ siteId: 'site-1', blobId: 'secret-1' }),
    getGraphData: (c) => c.site.getGraphData({ siteId: 'site-1' }),
    getTagIndex: (c) => c.site.getTagIndex({ siteId: 'site-1' }),
    getPagesByTag: (c) => c.site.getPagesByTag({ siteId: 'site-1', tag: 'x' }),
  };

  /** The error message a read rejects with, or 'ok'. */
  const outcome = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: Error) => e.message,
    );

  it('every public read throws UNAUTHORIZED on a MEMBERS site for an anonymous caller, a visitor-cookie holder and an uninvited signed-in user, and passes for a viewer', async () => {
    const cookie = await visitorCookie();
    const viewerOutcomes: Record<string, string> = {};
    for (const [name, read] of Object.entries(READS)) {
      // No session, no cookie.
      const anonymous = createCaller(
        createMockDb({ site: membersSite(), blobs: membersBlobs() }),
      );
      expect([name, await outcome(read(anonymous))]).toEqual([
        name,
        'Site access required',
      ]);

      // A visitor password cookie, presented on the site's own host.
      const cookieHolder = appRouter.createCaller({
        session: null,
        db: createMockDb({ site: membersSite(), blobs: membersBlobs() }) as any,
        headers: new Headers({ host: 'my-site.test.localhost', cookie }),
        siteViewerCache: new Map(),
      });
      expect([name, await outcome(read(cookieHolder))]).toEqual([
        name,
        'Site access required',
      ]);

      // Signed in on the cloud host, but not a member.
      const stranger = createCloudCallerAs(
        createMockDb({ site: membersSite(), blobs: membersBlobs() }),
        'stranger',
        membersSite(),
      );
      expect([name, await outcome(read(stranger))]).toEqual([
        name,
        'Site access required',
      ]);

      const viewer = createCloudCallerAs(
        createMockDb({ site: membersSite(), blobs: membersBlobs() }),
        'viewer-1',
        membersSite(),
      );
      viewerOutcomes[name] = await outcome(read(viewer));
    }
    // A viewer reads every one of them.
    expect(viewerOutcomes).toEqual(
      Object.fromEntries(Object.keys(READS).map((name) => [name, 'ok'])),
    );
  });

  it('narrowSiteForCaller withholds sensitive fields from a non-member on a MEMBERS site and returns them to a viewer', async () => {
    const cookie = await visitorCookie();
    const SENSITIVE = [
      'ghRepository',
      'ghBranch',
      'rootDir',
      'plan',
      'giscusRepoId',
      'giscusCategoryId',
      'installationRepository',
      'isTemporary',
      'expiresAt',
      'anonymousOwnerId',
    ] as const;
    const lookup = (c: Caller) =>
      c.site.get({ username: 'testuser', projectName: 'my-site' });

    const nonMembers: Caller[] = [
      createCaller(createMockDb({ site: membersSite() })),
      appRouter.createCaller({
        session: null,
        db: createMockDb({ site: membersSite() }) as any,
        headers: new Headers({ host: 'my-site.test.localhost', cookie }),
        siteViewerCache: new Map(),
      }),
      createCloudCallerAs(
        createMockDb({ site: membersSite() }),
        'stranger',
        membersSite(),
      ),
    ];
    for (const caller of nonMembers) {
      const site = (await lookup(caller)) as Record<string, unknown> | null;
      expect(site?.id).toBe('site-1');
      expect(site?.privacyMode).toBe('MEMBERS');
      for (const key of SENSITIVE) expect(site?.[key]).toBeUndefined();
    }

    const viewer = createCloudCallerAs(
      createMockDb({ site: membersSite() }),
      'viewer-1',
      membersSite(),
    );
    const full = await lookup(viewer);
    expect(full?.ghRepository).toBe('user/repo');
    expect(full?.plan).toBe('PREMIUM');
  });
});

describe('site.getById authorization', () => {
  it('rejects an unauthenticated caller', async () => {
    const db = createMockDb();
    const caller = createCaller(db);

    await expect(caller.site.getById({ id: 'site-1' })).rejects.toThrow(
      'UNAUTHORIZED',
    );
    expect(db.site.findFirst).not.toHaveBeenCalled();
  });

  it('getById loads siteAuthzSelect for the caller and returns null for a stranger', async () => {
    const db = createMockDb();
    const result = await createAuthenticatedCaller(db).site.getById({
      id: 'site-1',
    });

    expect(result?.id).toBe('site-1');
    expect(result).not.toHaveProperty('members');
    expect(result).not.toHaveProperty('userId');
    expect(db.site.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          members: {
            where: { userId: 'user-1' },
            select: { userId: true, role: true },
          },
        }),
      }),
    );
    expect(
      await createCallerAs(db, 'stranger').site.getById({ id: 'site-1' }),
    ).toBeNull();
  });
});

describe('site anonymous-lookup field narrowing', () => {
  const passwordSite = () =>
    makeSite({ privacyMode: 'PASSWORD', tokenVersion: 1 });

  const SENSITIVE_KEYS = [
    'ghRepository',
    'ghBranch',
    'rootDir',
    'plan',
    'giscusRepoId',
    'giscusCategoryId',
    'installationRepository',
    'isTemporary',
    'expiresAt',
    'anonymousOwnerId',
  ] as const;

  const expectStripped = (site: Record<string, unknown> | null) => {
    expect(site).not.toBeNull();
    // Routing/identity fields the render path and login page rely on remain.
    expect(site!.id).toBe('site-1');
    expect(site!.subdomain).toBe('my-site');
    expect(site!.projectName).toBe('my-site');
    expect(site!.privacyMode).toBe('PASSWORD');
    // Internal metadata is gone.
    for (const key of SENSITIVE_KEYS) {
      expect(site![key]).toBeUndefined();
    }
  };

  const expectFull = (site: Record<string, unknown> | null) => {
    expect(site).not.toBeNull();
    expect(site!.ghRepository).toBe('user/repo');
    expect(site!.ghBranch).toBe('main');
    expect(site!.plan).toBe('FREE');
  };

  describe('get', () => {
    it('strips sensitive fields for a PASSWORD site without a token', async () => {
      const db = createMockDb({ site: passwordSite() });
      const caller = createCaller(db);

      const site = await caller.site.get({
        username: 'testuser',
        projectName: 'my-site',
      });

      expectStripped(site);
    });

    it('returns the full record for a PUBLIC site without a token', async () => {
      const db = createMockDb({ site: makeSite() });
      const caller = createCaller(db);

      const site = await caller.site.get({
        username: 'testuser',
        projectName: 'my-site',
      });

      expectFull(site);
    });

    it('returns the full record to the owner of a PASSWORD site', async () => {
      const row = passwordSite();
      const db = createMockDb({ site: row });
      const caller = createCloudCallerAs(db, 'user-1', row);

      const site = await caller.site.get({
        username: 'testuser',
        projectName: 'my-site',
      });

      expectFull(site);
    });

    it('returns null for a missing site', async () => {
      const db = createMockDb({ site: null });
      const caller = createCaller(db);

      const site = await caller.site.get({
        username: 'nobody',
        projectName: 'nope',
      });

      expect(site).toBeNull();
    });
  });

  describe('getByDomain', () => {
    it('strips sensitive fields for a PASSWORD site without a token', async () => {
      const db = createMockDb({ site: passwordSite() });
      const caller = createCaller(db);

      const site = await caller.site.getByDomain({ domain: 'example.com' });

      expectStripped(site);
    });
  });

  describe('getAnonymous', () => {
    it('strips sensitive fields for a PASSWORD site without a token', async () => {
      const db = createMockDb({ site: passwordSite() });
      const caller = createCaller(db);

      const site = await caller.site.getAnonymous({ projectName: 'my-site' });

      expectStripped(site);
    });

    it('excludes expired sites: where has OR [expiresAt null, expiresAt > now]', async () => {
      const db = createMockDb({ site: makeSite() });
      const caller = createCaller(db);

      await caller.site.getAnonymous({ projectName: 'my-site' });

      const args = (db.site.findFirst as any).mock.calls[0][0];
      expect(args.where.projectName).toBe('my-site');
      expect(args.where.OR).toEqual([
        { expiresAt: null },
        { expiresAt: { gt: expect.any(Date) } },
      ]);
    });
  });

  it('never returns the raw ID of an anonymous owner to a visitor', async () => {
    const id = '3b241101-e2bb-4255-8caf-4136c566a962';
    const site = makeSite({ anonymousOwnerId: id });
    const db = createMockDb({ site });
    (db.site.findMany as any).mockResolvedValue([site]);
    const caller = createCaller(db);

    for (const found of [
      await caller.site.get({ username: 'u', projectName: 'my-site' }),
      await caller.site.getAnonymous({ projectName: 'my-site' }),
      await caller.site.getByDomain({ domain: 'example.com' }),
      ...(await caller.site.getMany({ ids: ['site-1'] })),
    ]) {
      expect(found?.anonymousOwnerId).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(found)).not.toContain(id);
    }
  });

  describe('getMany', () => {
    it('strips sensitive fields for a PASSWORD site without a token', async () => {
      const db = createMockDb({ site: passwordSite() });
      const caller = createCaller(db);

      const sites = await caller.site.getMany({ ids: ['site-1'] });

      expect(sites).toHaveLength(1);
      expectStripped(sites[0]!);
    });

    it('returns the full record for a PUBLIC site without a token (drag-and-drop)', async () => {
      const db = createMockDb({ site: makeSite() });
      const caller = createCaller(db);

      const sites = await caller.site.getMany({ ids: ['site-1'] });

      expect(sites).toHaveLength(1);
      expectFull(sites[0]!);
    });

    it('returns an empty array for no ids without touching the db', async () => {
      const db = createMockDb({ site: makeSite() });
      const caller = createCaller(db);

      const sites = await caller.site.getMany({ ids: [] });

      expect(sites).toEqual([]);
      expect(db.site.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('site.getChangelogEntries', () => {
  it('returns sorted direct entries of the folder, excluding README', async () => {
    const blobs = [
      makeBlob({
        id: 'r',
        path: 'changelog/README.md',
        appPath: '/changelog',
        metadata: { title: 'Changelog' },
      }),
      makeBlob({
        id: 'a',
        path: 'changelog/2026-01-01-a.md',
        appPath: '/changelog/2026-01-01-a',
        metadata: { title: 'A' },
      }),
      makeBlob({
        id: 'b',
        path: 'changelog/2026-02-01-b.md',
        appPath: '/changelog/2026-02-01-b',
        metadata: { title: 'B', date: '2026-02-01T00:00:00.000Z' },
      }),
      makeBlob({
        id: 'x',
        path: 'blog/post.md',
        appPath: '/blog/post',
        metadata: { title: 'X' },
      }),
    ];
    const caller = createCaller(createMockDb({ blobs }));
    const result = await caller.site.getChangelogEntries({
      siteId: 'site-1',
      dir: '/changelog',
    });
    expect(result.entries.map((e) => e.id)).toEqual(['b', 'a']);
    expect(result.entries[0]).toMatchObject({
      title: 'B',
      date: '2026-02-01',
      url: '/changelog/2026-02-01-b',
    });
  });

  it('resolves wiki-link images to site URLs', async () => {
    const blobs = [
      makeBlob({
        id: 'a',
        path: 'changelog/2026-01-01-a.md',
        appPath: '/changelog/2026-01-01-a',
        metadata: { title: 'A', image: '[[assets/shot.png]]' },
      }),
      makeBlob({
        id: 'img',
        path: 'assets/shot.png',
        appPath: null,
        extension: 'png',
        metadata: null,
      }),
    ];
    const caller = createCaller(createMockDb({ blobs }));
    const { entries } = await caller.site.getChangelogEntries({
      siteId: 'site-1',
      dir: 'changelog',
    });
    expect(entries[0]!.image).toContain('assets/shot.png');
    expect(entries[0]!.image).not.toContain('[[');
  });

  it('throws NOT_FOUND for an unknown site', async () => {
    const caller = createCaller(createMockDb({ site: null }));
    await expect(
      caller.site.getChangelogEntries({ siteId: 'nope', dir: 'changelog' }),
    ).rejects.toThrow();
  });
});

describe('site.getTagIndex', () => {
  it('folds case variants, counts distinct blobs, sorts by count then name', async () => {
    const blobs = [
      makeBlob({ id: 'b1' }),
      makeBlob({ id: 'b2' }),
      makeBlob({ id: 'b3' }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'Book' }), // identity "book"
      makeTag({ blobId: 'b2', tag: 'book' }), // identity "book" (folded)
      makeTag({ blobId: 'b3', tag: 'film', source: 'inline' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getTagIndex({ siteId: 'site-1' });
    expect(result).toEqual([
      { tag: 'Book', count: 2 }, // first-seen casing, two distinct blobs
      { tag: 'film', count: 1 },
    ]);
  });

  it('counts one blob once even if it carries the same identity twice', async () => {
    const blobs = [makeBlob({ id: 'b1' })];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'book' }),
      makeTag({ blobId: 'b1', tag: 'Book' }), // same identity, same blob
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getTagIndex({ siteId: 'site-1' });
    expect(result).toEqual([{ tag: 'book', count: 1 }]);
  });

  it("leaves out drafts' tags", async () => {
    const blobs = [
      makeBlob({ id: 'b1' }),
      makeBlob({ id: 'd1', metadata: { title: 'D', draft: true } }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'book' }),
      makeTag({ blobId: 'd1', tag: 'book' }),
      makeTag({ blobId: 'd1', tag: 'secret' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    expect(await caller.site.getTagIndex({ siteId: 'site-1' })).toEqual([
      { tag: 'book', count: 1 },
    ]);
  });

  it('returns an empty array when the site has no tags', async () => {
    const caller = createCaller(createMockDb({ tags: [] }));
    expect(await caller.site.getTagIndex({ siteId: 'site-1' })).toEqual([]);
  });
});

describe('site.getPagesByTag', () => {
  it('leaves the custom 404 page out of tag pages and counts', async () => {
    const blobs = [
      makeBlob({ id: 'b1', path: 'a.md', appPath: '/a' }),
      makeBlob({ id: 'lost', path: '404.md', appPath: '/404' }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'book' }),
      makeTag({ blobId: 'lost', tag: 'book' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'book',
    });
    expect(result.map((p) => p.href)).toEqual(['/a']);
    expect(await caller.site.getTagIndex({ siteId: 'site-1' })).toEqual([
      { tag: 'book', count: 1 },
    ]);
  });

  it('matches case-insensitively and includes descendant tags', async () => {
    const blobs = [
      makeBlob({ id: 'b1', appPath: '/a', metadata: { title: 'A' } }),
      makeBlob({ id: 'b2', appPath: '/b', metadata: { title: 'B' } }),
      makeBlob({ id: 'b3', appPath: '/c', metadata: { title: 'C' } }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'Book' }), // exact match (folded)
      makeTag({ blobId: 'b2', tag: 'book/fiction' }), // descendant
      makeTag({ blobId: 'b3', tag: 'film' }), // unrelated
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'book',
    });
    expect(result.map((p) => p.href).sort()).toEqual(['/a', '/b']);
  });

  it('sorts by date desc, dated pages first, then title asc', async () => {
    const blobs = [
      makeBlob({
        id: 'b1',
        appPath: '/old',
        metadata: { title: 'Old', date: '2020-01-01' },
      }),
      makeBlob({
        id: 'b2',
        appPath: '/new',
        metadata: { title: 'New', date: '2024-01-01' },
      }),
      makeBlob({ id: 'b3', appPath: '/zeta', metadata: { title: 'Zeta' } }),
      makeBlob({ id: 'b4', appPath: '/alpha', metadata: { title: 'Alpha' } }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'book' }),
      makeTag({ blobId: 'b2', tag: 'book' }),
      makeTag({ blobId: 'b3', tag: 'book' }),
      makeTag({ blobId: 'b4', tag: 'book' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'book',
    });
    expect(result.map((p) => p.title)).toEqual(['New', 'Old', 'Alpha', 'Zeta']);
  });

  it('does not throw when a title is a non-string (e.g. `title: 1984`)', async () => {
    // Frontmatter YAML `title: 1984` parses as a number; the sort must not
    // call `.localeCompare` on it. Numeric titles are stringified for display.
    const blobs = [
      makeBlob({
        id: 'b1',
        appPath: '/nineteen-eighty-four',
        metadata: { title: 1984 },
      }),
      makeBlob({
        id: 'b2',
        appPath: '/brave',
        metadata: { title: 'Brave New World' },
      }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'classics' }),
      makeTag({ blobId: 'b2', tag: 'classics' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'classics',
    });
    expect(result.map((p) => p.title).sort()).toEqual([
      '1984',
      'Brave New World',
    ]);
  });

  it('leaves out draft: true pages', async () => {
    const blobs = [
      makeBlob({ id: 'b1', appPath: '/a', metadata: { title: 'A' } }),
      makeBlob({
        id: 'd1',
        appPath: '/d',
        metadata: { title: 'D', draft: 'true' },
      }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'book' }),
      makeTag({ blobId: 'd1', tag: 'book' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'book',
    });
    expect(result.map((p) => p.href)).toEqual(['/a']);
  });

  it('prefers permalink over appPath for the href', async () => {
    const blobs = [
      makeBlob({ id: 'b1', appPath: '/app-path', permalink: '/perma' }),
    ];
    const tags = [makeTag({ blobId: 'b1', tag: 'book' })];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'book',
    });
    expect(result[0]!.href).toBe('/perma');
  });

  it('dedups a blob that matches both the exact tag and a descendant', async () => {
    const blobs = [
      makeBlob({ id: 'b1', appPath: '/a', metadata: { title: 'A' } }),
    ];
    const tags = [
      makeTag({ blobId: 'b1', tag: 'book' }),
      makeTag({ blobId: 'b1', tag: 'book/fiction' }),
    ];
    const caller = createCaller(createMockDb({ blobs, tags }));
    const result = await caller.site.getPagesByTag({
      siteId: 'site-1',
      tag: 'book',
    });
    expect(result).toHaveLength(1);
    expect(result[0]!.href).toBe('/a');
  });

  it('returns an empty array when no page carries the tag', async () => {
    const caller = createCaller(
      createMockDb({ blobs: [makeBlob({ id: 'b1' })], tags: [] }),
    );
    expect(
      await caller.site.getPagesByTag({ siteId: 'site-1', tag: 'missing' }),
    ).toEqual([]);
  });
});

describe('site.getCustomStylesheet', () => {
  beforeEach(() => {
    vi.mocked(fetchFile).mockReset();
  });

  it('returns the content version, Google Fonts flag and card style, not the CSS', async () => {
    const css =
      "@import url('https://fonts.googleapis.com/css2?family=Inter');\n:root{--font-heading:'Inter',sans-serif}";
    vi.mocked(fetchFile).mockResolvedValue(css);
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getCustomStylesheet({ siteId: 'site-1' }),
    ).resolves.toEqual({
      version: customCssVersion(css),
      usesGoogleFonts: true,
      card: { headingFont: 'Inter', googleFamilies: ['Inter'] },
    });
    expect(fetchFile).toHaveBeenCalledWith({
      projectId: 'site-1',
      path: 'custom.css',
    });
  });

  it('changes version when the content changes', async () => {
    const caller = createCaller(createMockDb({}));
    vi.mocked(fetchFile).mockResolvedValueOnce('a { color: red }');
    const before = await caller.site.getCustomStylesheet({ siteId: 'site-1' });
    vi.mocked(fetchFile).mockResolvedValueOnce('a { color: blue }');
    const after = await caller.site.getCustomStylesheet({ siteId: 'site-1' });

    expect(before?.version).not.toBe(after?.version);
    expect(before?.usesGoogleFonts).toBe(false);
  });

  it.each([
    ['missing', null],
    ['whitespace-only', '  \n\t '],
  ])('returns null when custom.css is %s', async (_label, content) => {
    vi.mocked(fetchFile).mockResolvedValue(content);
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getCustomStylesheet({ siteId: 'site-1' }),
    ).resolves.toBeNull();
  });

  it('lets storage errors throw (so they are not cached as "no CSS")', async () => {
    vi.mocked(fetchFile).mockRejectedValue(new Error('S3 down'));
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getCustomStylesheet({ siteId: 'site-1' }),
    ).rejects.toThrow();
  });
});

describe('site.getSiteChromeFile', () => {
  beforeEach(() => {
    vi.mocked(fetchFile).mockReset();
  });

  it('returns the content of the root _footer.html', async () => {
    vi.mocked(fetchFile).mockResolvedValue('<p>Footer <b>text</b></p>');
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getSiteChromeFile({ siteId: 'site-1', path: '_footer.html' }),
    ).resolves.toBe('<p>Footer <b>text</b></p>');
    expect(fetchFile).toHaveBeenCalledWith({
      projectId: 'site-1',
      path: '_footer.html',
    });
  });

  it('returns the content of the root _navbar.html', async () => {
    vi.mocked(fetchFile).mockResolvedValue('<a href="/">Home</a>');
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getSiteChromeFile({ siteId: 'site-1', path: '_navbar.html' }),
    ).resolves.toBe('<a href="/">Home</a>');
    expect(fetchFile).toHaveBeenCalledWith({
      projectId: 'site-1',
      path: '_navbar.html',
    });
  });

  it('rejects paths that are not reserved site-chrome files', async () => {
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getSiteChromeFile({
        siteId: 'site-1',
        path: 'secret/notes.md' as any,
      }),
    ).rejects.toThrow();
    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('returns null when the site has no _footer.html', async () => {
    vi.mocked(fetchFile).mockResolvedValue(null);
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getSiteChromeFile({ siteId: 'site-1', path: '_footer.html' }),
    ).resolves.toBeNull();
  });

  it('returns null when fetching the file fails', async () => {
    vi.mocked(fetchFile).mockRejectedValue(new Error('S3 down'));
    const caller = createCaller(createMockDb({}));

    await expect(
      caller.site.getSiteChromeFile({ siteId: 'site-1', path: '_footer.html' }),
    ).resolves.toBeNull();
  });
});

describe('site.getAuthors', () => {
  /** A db whose blob queries honour `OR` of exact/`endsWith` paths, for both the legacy and current lookups. */
  function authorDb(rows: ReturnType<typeof makeBlob>[]) {
    const db = createMockDb({ blobs: rows }) as any;
    const matches = (w: any, b: ReturnType<typeof makeBlob>) =>
      (!w?.siteId || b.siteId === w.siteId) &&
      (!w?.OR ||
        (w.OR as any[]).some((c) =>
          typeof c.path === 'string'
            ? b.path === c.path
            : b.path.endsWith(c.path.endsWith),
        ));
    db.blob.findFirst = vi.fn(
      async (args: any) => rows.find((b) => matches(args?.where, b)) ?? null,
    );
    db.blob.findMany = vi.fn(async (args: any) =>
      rows
        .filter((b) => matches(args?.where, b))
        .map((b) =>
          args?.select?.metadata
            ? {
                id: b.id,
                path: b.path,
                appPath: b.appPath,
                permalink: b.permalink,
                metadata: b.metadata,
              }
            : { path: b.path },
        ),
    );
    return db;
  }

  it('uses anchored matching (jane does not resolve mary-jane.md)', async () => {
    const db = authorDb([
      makeBlob({
        id: 'b-mj',
        path: 'people/mary-jane.md',
        appPath: '/people/mary-jane',
        metadata: { title: 'Mary Jane' },
      }),
    ]);
    const caller = createCaller(db);
    expect(
      await caller.site.getAuthors({ siteId: 'site-1', authors: ['jane'] }),
    ).toEqual([{ key: 'jane', name: 'jane', url: null }]);
  });

  it('keeps the alias of an unresolved wiki link', async () => {
    const caller = createCaller(authorDb([]));
    expect(
      await caller.site.getAuthors({
        siteId: 'site-1',
        authors: ['[[jane|Jane Doe]]'],
      }),
    ).toEqual([{ key: '[[jane|Jane Doe]]', name: 'Jane Doe', url: null }]);
  });

  it('still resolves an exact author page', async () => {
    const db = authorDb([
      makeBlob({
        id: 'b-j',
        path: 'people/jane.md',
        appPath: '/people/jane',
        metadata: { title: 'Jane Doe' },
      }),
    ]);
    const caller = createCaller(db);
    expect(
      await caller.site.getAuthors({ siteId: 'site-1', authors: ['jane'] }),
    ).toEqual([{ key: 'b-j', name: 'Jane Doe', url: '/people/jane' }]);
  });
});

describe('site.getConfig — a bad config.json never 500s the site', () => {
  beforeEach(() => {
    vi.mocked(fetchFile).mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('falls back to the dashboard config when config.json is not valid JSON', async () => {
    vi.mocked(fetchFile).mockResolvedValue('{ "siteName": "Broken", ');
    const db = createMockDb({
      site: makeSite({ configJson: { siteName: 'From DB', showToc: false } }),
    });
    const caller = createCaller(db);

    await expect(caller.site.getConfig({ siteId: 'site-1' })).resolves.toEqual({
      siteName: 'From DB',
      showToc: false,
    });
  });

  it('drops a malformed field but keeps the rest of config.json', async () => {
    vi.mocked(fetchFile).mockResolvedValue(
      JSON.stringify({
        siteName: 'From file',
        footer: { navigation: [{ name: 'Blog', href: '/blog' }] },
        showTags: false,
        annotations: true,
      }),
    );
    const db = createMockDb({ site: makeSite({ configJson: null }) });
    const caller = createCaller(db);

    await expect(caller.site.getConfig({ siteId: 'site-1' })).resolves.toEqual({
      siteName: 'From file',
      footer: { navigation: [] },
      showTags: false,
      annotations: true,
    });
  });
});

describe('site.create rate limit', () => {
  function createDb(existing: { id: string } | null = null) {
    const created = makeSite({
      id: 'new-site',
      projectName: 'docs',
      installationRepository: null,
    });
    return {
      site: {
        findFirst: vi.fn(async () => existing),
        create: vi.fn(async () => created),
        findUnique: vi.fn(async () => created),
      },
      user: {
        findUnique: vi.fn(async () => ({
          email: null,
          name: 'R',
          username: 'testuser',
        })),
      },
    };
  }

  beforeEach(() => {
    vi.mocked(siteCreateAllowed).mockReset().mockResolvedValue(true);
  });

  it('counts a hit for the user and creates when allowed', async () => {
    const db = createDb();
    await createAuthenticatedCaller(db as any).site.create({
      projectName: 'docs',
    });
    expect(siteCreateAllowed).toHaveBeenCalledWith('user-1');
    expect(db.site.create).toHaveBeenCalled();
    expect(startedPublishing).toHaveBeenCalledWith('user-1');
  });

  it('throws TOO_MANY_REQUESTS with the message and does not create', async () => {
    vi.mocked(siteCreateAllowed).mockResolvedValue(false);
    const db = createDb();
    await expect(
      createAuthenticatedCaller(db as any).site.create({ projectName: 'docs' }),
    ).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message:
        "You've created 20 sites in the last hour. Try again later, or get in touch if you need more.",
    });
    expect(db.site.create).not.toHaveBeenCalled();
  });

  it('does not count an invalid name (BAD_REQUEST)', async () => {
    const db = createDb();
    await expect(
      createAuthenticatedCaller(db as any).site.create({ projectName: '///' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(siteCreateAllowed).not.toHaveBeenCalled();
  });
});

/** Saving a domain locks the pair and checks that no other site holds it. */
function allowDomainClaim(db: any) {
  db.$executeRaw = vi.fn(async () => 1);
  db.$queryRaw = vi.fn(async () => [{ locked: true }]);
  db.site.findFirst = vi.fn(async () => null);
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
}

describe('site.update key classification', () => {
  it('classifies every SiteUpdateKey', () => {
    expect(SITE_UPDATE_KEY_ROLE).toEqual({
      customDomain: 'owner',
      rootDir: 'owner',
      enableComments: 'admin',
      enableSearch: 'admin',
      enableRss: 'admin',
      syntaxMode: 'admin',
      giscusRepoId: 'admin',
      giscusCategoryId: 'admin',
      showSidebar: 'admin',
      showBuiltWithButton: 'admin',
      showRawLink: 'admin',
      hideBranding: 'admin',
    });
  });

  it('SITE_UPDATE_KEY_ROLE classifies every key as owner or admin', () => {
    for (const v of Object.values(SITE_UPDATE_KEY_ROLE))
      expect(['owner', 'admin']).toContain(v);
  });

  it.each(Object.values(SiteUpdateKey))(
    'admin on a Premium site and key %s',
    async (key) => {
      const db = createMockDb({ site: sharedSite() });
      (db.site as any).update = vi.fn(async () => sharedSite());
      const call = createCallerAs(db, 'admin-1').site.update({
        id: 'site-1',
        key,
        value: 'true',
      });
      if (SITE_UPDATE_KEY_ROLE[key] === 'owner') {
        await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
        expect((db.site as any).update).not.toHaveBeenCalled();
      } else {
        await call;
        expect((db.site as any).update).toHaveBeenCalled();
      }
    },
  );

  it('owner may still change customDomain', async () => {
    const db = createMockDb({ site: makeSite({ plan: 'PREMIUM' }) });
    allowDomainClaim(db);
    (db.site as any).update = vi.fn(async () => makeSite());
    await createAuthenticatedCaller(db).site.update({
      id: 'site-1',
      key: SiteUpdateKey.customDomain,
      value: 'example.com',
    });
    expect((db.site as any).update).toHaveBeenCalled();
  });

  it.each([
    ['a new domain', 'new.example.com', 'new.example.com'],
    ['the same domain again', 'old.example.com', 'old.example.com'],
    ['an empty value (removing the domain)', '', null],
  ])(
    'saving %s stops redirecting until a request comes through it',
    async (_, value, saved) => {
      const live = makeSite({
        plan: 'PREMIUM',
        customDomain: 'old.example.com',
        customDomainLiveAt: new Date('2026-01-01T00:00:00Z'),
      });
      const db = createMockDb({ site: live });
      allowDomainClaim(db);
      (db.site as any).update = vi.fn(async () => live);
      await createAuthenticatedCaller(db).site.update({
        id: 'site-1',
        key: SiteUpdateKey.customDomain,
        value,
      });
      expect((db.site as any).update.mock.calls[0][0].data).toEqual({
        customDomain: saved,
        customDomainLiveAt: null,
      });
    },
  );
});

describe('site.update customDomain errors', () => {
  it('says a domain is taken when another site holds it', async () => {
    const db = createMockDb({ site: makeSite({ plan: 'PREMIUM' }) });
    allowDomainClaim(db);
    (db.site as any).findFirst = vi.fn(async () => ({ id: 'other' }));
    (db.site as any).update = vi.fn();
    await expect(
      createAuthenticatedCaller(db).site.update({
        id: 'site-1',
        key: SiteUpdateKey.customDomain,
        value: 'example.com',
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('already used by another'),
    });
    expect((db.site as any).update).not.toHaveBeenCalled();
  });

  it('refuses a domain on a Free site', async () => {
    const db = createMockDb({ site: makeSite() });
    await expect(
      createAuthenticatedCaller(db).site.update({
        id: 'site-1',
        key: SiteUpdateKey.customDomain,
        value: 'example.com',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('site router: publish vs admin', () => {
  it('editor cannot update a setting (NOT_FOUND)', async () => {
    const db = createMockDb({ site: editorSite() });
    (db.site as any).update = vi.fn(async () => editorSite());
    await expect(
      createCallerAs(db, 'editor-2').site.update({
        id: 'site-1',
        key: SiteUpdateKey.enableSearch,
        value: 'true',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((db.site as any).update).not.toHaveBeenCalled();
  });

  it('admin can update an admin setting but not customDomain (FORBIDDEN)', async () => {
    const db = createMockDb({ site: sharedSite() });
    (db.site as any).update = vi.fn(async () => sharedSite());
    const c = createCallerAs(db, 'admin-1');
    await c.site.update({
      id: 'site-1',
      key: SiteUpdateKey.enableSearch,
      value: 'true',
    });
    expect((db.site as any).update).toHaveBeenCalledTimes(1);
    await expect(
      c.site.update({
        id: 'site-1',
        key: SiteUpdateKey.customDomain,
        value: 'example.com',
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Only the site owner can change this setting',
    });
    expect((db.site as any).update).toHaveBeenCalledTimes(1);
  });

  it('editor cannot set read access, updateDbConfig, getDbConfig or getAssetUploadUrl', async () => {
    const db = createMockDb({ site: editorSite() });
    (db.site as any).update = vi.fn(async () => editorSite());
    const c = createCallerAs(db, 'editor-2');
    await expect(
      c.site.setReadAccess({ id: 'site-1', mode: 'PUBLIC' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      c.site.updateDbConfig({ siteId: 'site-1', config: { siteName: 'X' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      c.site.getDbConfig({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      c.site.getAssetUploadUrl({
        siteId: 'site-1',
        field: 'logo',
        contentType: 'image/png',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((db.site as any).update).not.toHaveBeenCalled();
  });

  it('editor can read getById (including sensitive fields) and getPublishHistory', async () => {
    const db = createMockDb({ site: editorSite() });
    (db.publish as any).findMany = vi.fn(async () => []);
    const c = createCallerAs(db, 'editor-2');
    const site = await c.site.getById({ id: 'site-1' });
    expect(site?.id).toBe('site-1');
    expect(site?.ghRepository).toBe('user/repo');
    expect(site).toHaveProperty('plan', 'PREMIUM');
    await expect(c.site.getPublishHistory({ id: 'site-1' })).resolves.toEqual(
      [],
    );
    await expect(
      c.site.getLatestPublishState({ id: 'site-1' }),
    ).resolves.toBeTruthy();
  });

  it('getPublishHistory turns skipped files into one line, removed ones first', async () => {
    const db = createMockDb({ site: editorSite() });
    const row = (path: string, changeType: string, error: string | null) => ({
      id: path,
      path,
      changeType,
      status: error ? 'canceled' : 'success',
      error,
    });
    const names = ['.env', 'a.log', 'b.log', 'c.log', 'd.log', 'node_modules/'];
    (db.publish as any).findMany = vi.fn(async () => [
      {
        id: 'p1',
        files: [
          row('page.md', 'added', null),
          row('node_modules/a/README.md', 'deleted', null),
          ...names.map((name) => row(name, 'added', 'Skipped by default')),
        ],
      },
    ]);
    const [entry] = await createCallerAs(db, 'editor-2').site.getPublishHistory(
      { id: 'site-1' },
    );
    expect(entry!.note).toBe(
      'Skipped 6 by default: node_modules/ (removed from your site), .env, a.log, b.log, c.log and 1 more.',
    );
    expect(entry!.files.map((f) => f.path)).toEqual([
      'page.md',
      'node_modules/a/README.md',
    ]);
    expect(entry!.counts).toMatchObject({ added: 1, deleted: 1, canceled: 0 });
  });

  it.each(['VIEWER', 'COMMENTER'])(
    '%s row reads no publish state and no site record',
    async (role) => {
      const db = createMockDb({
        site: makeSite({
          plan: 'PREMIUM',
          members: [{ userId: 'reader-1', role }],
        }),
      });
      const c = createCallerAs(db, 'reader-1');
      expect(await c.site.getById({ id: 'site-1' })).toBeNull();
      await expect(
        c.site.getPublishHistory({ id: 'site-1' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
  );

  it('admin on a FREE site is denied every procedure', async () => {
    const db = createMockDb({ site: sharedSite('FREE') });
    const c = createCallerAs(db, 'admin-1');
    await expect(
      c.site.update({
        id: 'site-1',
        key: SiteUpdateKey.enableRss,
        value: 'true',
      }),
    ).rejects.toThrow('Site not found');
    await expect(c.site.getDbConfig({ siteId: 'site-1' })).rejects.toThrow(
      'Site not found',
    );
    await expect(
      c.site.getLatestPublishState({ id: 'site-1' }),
    ).rejects.toThrow('Site not found');
    await expect(
      c.site.setReadAccess({ id: 'site-1', mode: 'PUBLIC' }),
    ).rejects.toThrow('Site not found');
    expect(await c.site.getById({ id: 'site-1' })).toBeNull();
  });

  it('removed editor (no member row) is denied', async () => {
    const db = createMockDb({ site: makeSite({ plan: 'PREMIUM' }) });
    await expect(
      createCallerAs(db, 'admin-1').site.getPublishHistory({ id: 'site-1' }),
    ).rejects.toThrow('Site not found');
  });

  it('admin on a Premium site can read state, history, config and getById', async () => {
    const db = createMockDb({ site: sharedSite() });
    (db.publish as any).findMany = vi.fn(async () => []);
    const c = createCallerAs(db, 'admin-1');
    await expect(
      c.site.getLatestPublishState({ id: 'site-1' }),
    ).resolves.toBeTruthy();
    await expect(c.site.getPublishHistory({ id: 'site-1' })).resolves.toEqual(
      [],
    );
    await expect(c.site.getDbConfig({ siteId: 'site-1' })).resolves.toBeNull();
    expect((await c.site.getById({ id: 'site-1' }))?.id).toBe('site-1');
  });

  it('admin on a Premium site can make the site public, update config and get an upload URL', async () => {
    const db = createMockDb({ site: sharedSite() });
    (db.site as any).update = vi.fn(async () => sharedSite());
    const c = createCallerAs(db, 'admin-1');
    await expect(
      c.site.setReadAccess({ id: 'site-1', mode: 'PUBLIC' }),
    ).resolves.toBeTruthy();
    await expect(
      c.site.updateDbConfig({ siteId: 'site-1', config: { siteName: 'X' } }),
    ).resolves.toBeUndefined();
    await expect(
      c.site.getAssetUploadUrl({
        siteId: 'site-1',
        field: 'logo',
        contentType: 'image/png',
      }),
    ).resolves.toMatchObject({ uploadUrl: 'https://upload.test/x' });
    expect((db.site as any).update).toHaveBeenCalledTimes(2);
  });

  it('getAssetUploadUrl returns a new URL for every upload, so a replaced image is never served from cache', async () => {
    const db = createMockDb({ site: sharedSite() });
    const c = createCallerAs(db, 'admin-1');
    const upload = () =>
      c.site.getAssetUploadUrl({
        siteId: 'site-1',
        field: 'logo',
        contentType: 'image/webp',
      });
    const first = await upload();
    const second = await upload();
    expect(first.publicUrl).toMatch(
      /\/site-1\/assets\/logo-[0-9a-f]{8}\.webp$/,
    );
    expect(second.publicUrl).not.toBe(first.publicUrl);
  });

  it('getPublishHistory lists failed files first', async () => {
    const db = createMockDb({ site: sharedSite() });
    const file = (path: string, status: string) => ({
      id: path,
      path,
      changeType: 'updated',
      status,
      error: null,
    });
    (db.publish as any).findMany = vi.fn(async () => [
      {
        id: 'p1',
        startedAt: new Date(),
        completedAt: new Date(),
        source: 'cli',
        legacy: false,
        user: null,
        files: [
          file('a.md', 'success'),
          file('b.md', 'error'),
          file('c.md', 'canceled'),
          file('d.md', 'expired'),
        ],
      },
    ]);
    const [row] = await createCallerAs(db, 'admin-1').site.getPublishHistory({
      id: 'site-1',
    });
    expect(row?.files.map((f) => f.path)).toEqual([
      'b.md',
      'd.md',
      'a.md',
      'c.md',
    ]);
  });

  it('getPublishHistory exposes the publisher username', async () => {
    const db = createMockDb({ site: sharedSite() });
    (db.publish as any).findMany = vi.fn(async () => [
      {
        id: 'p1',
        startedAt: new Date(),
        completedAt: new Date(),
        source: 'CLI',
        gitCommitSha: null,
        gitCommitMessage: null,
        legacy: false,
        user: { username: 'ada' },
        files: [],
      },
      {
        id: 'p2',
        startedAt: new Date(),
        completedAt: null,
        source: 'CLI',
        gitCommitSha: null,
        gitCommitMessage: null,
        legacy: true,
        user: null,
        files: [],
      },
    ]);
    const rows = await createCallerAs(db, 'admin-1').site.getPublishHistory({
      id: 'site-1',
    });
    expect(rows.map((r) => r.publishedBy)).toEqual(['ada', null]);
  });

  it('delete removes the content first and keeps the site when that fails', async () => {
    const db = createMockDb({ site: sharedSite() });
    const deleteRow = vi.fn();
    (db.site as any).delete = deleteRow;
    const { userId } = sharedSite();
    const before = vi.mocked(deleteProject).mock.calls.length;
    vi.mocked(deleteProject).mockRejectedValueOnce(new Error('storage'));

    const remove = () =>
      createCallerAs(db, userId).site.delete({ id: 'site-1' });
    await expect(remove()).rejects.toThrow();
    expect(deleteRow).not.toHaveBeenCalled();

    await remove();
    expect(deleteSiteCollection).toHaveBeenCalledWith('site-1');
    expect(deleteRow).toHaveBeenCalledTimes(1);
    // The failed try, then once before and once after the row is deleted.
    expect(vi.mocked(deleteProject).mock.calls.length - before).toBe(3);
  });

  it.each([
    [
      'renameSite',
      (c: any) => c.site.renameSite({ id: 'site-1', name: 'new' }),
    ],
    ['delete', (c: any) => c.site.delete({ id: 'site-1' })],
    [
      'connectGitHub',
      (c: any) =>
        c.site.connectGitHub({
          siteId: 'site-1',
          ghRepository: 'a/b',
          ghBranch: 'main',
        }),
    ],
    [
      'disconnectGitHub',
      (c: any) => c.site.disconnectGitHub({ siteId: 'site-1' }),
    ],
    [
      'reconnectSiteToGitHubApp',
      (c: any) => c.site.reconnectSiteToGitHubApp({ siteId: 'site-1' }),
    ],
  ])('editor on a Premium site is denied %s', async (_name, run) => {
    const db = createMockDb({ site: sharedSite() });
    (db.site as any).update = vi.fn();
    (db.site as any).delete = vi.fn();
    await expect(run(createCallerAs(db, 'admin-1'))).rejects.toThrow(
      'Site not found',
    );
    expect((db.site as any).update).not.toHaveBeenCalled();
    expect((db.site as any).delete).not.toHaveBeenCalled();
  });
});

describe('site.create account plan', () => {
  function createDb() {
    const created = makeSite({
      id: 'new-site',
      projectName: 'docs',
      installationRepository: null,
    });
    return {
      site: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => created),
        findUnique: vi.fn(async () => created),
      },
      user: {
        findUnique: vi.fn(async () => ({
          email: null,
          name: 'R',
          username: 'testuser',
        })),
      },
    };
  }

  const dbSite = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    plan: 'FREE',
    planSource: null,
    customDomain: null,
    storageAllowanceBytes: null,
    subscription: null,
    ...overrides,
  });

  beforeEach(() => {
    vi.mocked(siteCreateAllowed).mockReset().mockResolvedValue(true);
    vi.mocked(prisma.site.findMany).mockReset();
    vi.mocked(prisma.site.updateMany)
      .mockReset()
      .mockResolvedValue({ count: 1 } as any);
    vi.mocked(prisma.accountSubscription.findUnique).mockReset();
  });

  it('puts the new site on a live account plan', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'active',
    } as any);
    vi.mocked(prisma.site.findMany).mockResolvedValue([
      ...['a', 'b', 'c', 'd'].map((id) =>
        dbSite(id, { plan: 'PREMIUM', planSource: 'ACCOUNT' }),
      ),
      dbSite('new-site'),
    ] as any);

    await createAuthenticatedCaller(createDb() as any).site.create({
      projectName: 'docs',
    });

    expect(prisma.site.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 'new-site', plan: 'FREE', planSource: null },
      data: { plan: 'PREMIUM', planSource: 'ACCOUNT' },
    });
  });

  it('does not reconcile without an account subscription', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue(null);

    await createAuthenticatedCaller(createDb() as any).site.create({
      projectName: 'docs',
    });

    expect(prisma.accountSubscription.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-1' } }),
    );
    expect(prisma.site.findMany).not.toHaveBeenCalled();
  });

  it('creates the site even when the reconciler throws', async () => {
    vi.mocked(prisma.accountSubscription.findUnique).mockResolvedValue({
      status: 'active',
    } as any);
    vi.mocked(prisma.site.findMany).mockRejectedValue(new Error('db down'));
    const db = createDb();

    await expect(
      createAuthenticatedCaller(db as any).site.create({ projectName: 'docs' }),
    ).resolves.toMatchObject({ id: 'new-site' });
    expect(db.site.create).toHaveBeenCalled();
  });
});

// flowershow-9pyw: these lookups run on every public page view, outside any
// data cache. A full Site row carries large JSONB columns (configJson, legacy
// GitHub `tree`), and reading it here drove Neon egress to ~6.5 TB/month.
describe('public read paths select only narrow Site fields', () => {
  const HEAVY_SITE_COLUMNS = ['tree', 'configJson', 'accessPasswordHash'];

  const calls: Array<
    [string, (c: ReturnType<typeof createCaller>) => unknown]
  > = [
    [
      'getCustomStylesheet',
      (c) => c.site.getCustomStylesheet({ siteId: 'site-1' }),
    ],
    [
      'getSiteChromeFile',
      (c) =>
        c.site.getSiteChromeFile({ siteId: 'site-1', path: '_footer.html' }),
    ],
    ['getSiteTree', (c) => c.site.getSiteTree({ siteId: 'site-1' })],
    [
      'getListComponentItems',
      (c) => c.site.getListComponentItems({ siteId: 'site-1', dir: '/' }),
    ],
    [
      'getChangelogEntries',
      (c) => c.site.getChangelogEntries({ siteId: 'site-1', dir: 'changelog' }),
    ],
    ['getBlob', (c) => c.site.getBlob({ siteId: 'site-1', slug: '/' })],
    ['getBlobContent', (c) => c.site.getBlobContent({ id: 'blob-1' })],
    [
      'getAuthors',
      (c) => c.site.getAuthors({ siteId: 'site-1', authors: ['a'] }),
    ],
    [
      'getPermalinksMapping',
      (c) => c.site.getPermalinksMapping({ siteId: 'site-1' }),
    ],
    ['getPermalinks', (c) => c.site.getPermalinks({ siteId: 'site-1' })],
    ['getAllBlobPaths', (c) => c.site.getAllBlobPaths({ siteId: 'site-1' })],
  ];

  it.each(calls)('%s never reads a full Site row', async (_name, call) => {
    const db = createMockDb({ blobs: [makeBlob()] }) as any;
    await Promise.resolve(call(createCaller(db))).catch(() => undefined);

    const siteArgs = [
      ...db.site.findUnique.mock.calls,
      ...db.site.findFirst.mock.calls,
      ...db.site.findMany.mock.calls,
    ].map(([args]) => args);
    // Site rows reached through a blob relation count too.
    const blobArgs = [
      ...db.blob.findFirst.mock.calls,
      ...db.blob.findMany.mock.calls,
    ].map(([args]) => args);

    // Guard against a vacuous pass: the procedure must have reached the db.
    expect(siteArgs.length + blobArgs.length).toBeGreaterThan(0);

    for (const args of siteArgs) {
      expect(args.include).toBeUndefined();
      expect(args.select).toBeDefined();
      for (const col of HEAVY_SITE_COLUMNS) {
        expect(args.select[col]).toBeUndefined();
      }
      // A related User must be narrowed too, never `user: true`.
      if (args.select.user !== undefined) {
        expect(args.select.user.select).toBeDefined();
      }
    }
    for (const args of blobArgs) {
      expect(args?.include?.site).toBeUndefined();
      expect(args?.select?.site === true).toBe(false);
    }
  });
});

describe('site.setReadAccess', () => {
  const passwordSite = () =>
    makeSite({
      plan: 'PREMIUM',
      privacyMode: 'PASSWORD',
      accessPasswordHash: 'oldhash',
      accessPasswordUpdatedAt: new Date(1000),
      tokenVersion: 4,
    });
  const membersSite = (plan: 'FREE' | 'PREMIUM' = 'PREMIUM') =>
    makeSite({
      plan,
      privacyMode: 'MEMBERS',
      accessPasswordHash: null,
      accessPasswordUpdatedAt: new Date(1000),
      tokenVersion: 4,
    });

  function setup(site: ReturnType<typeof makeSite>) {
    const db = createMockDb({ site });
    (db.site as any).update = vi.fn(async () => site);
    return { db, update: (db.site as any).update };
  }
  const markerOrder = () =>
    vi.mocked(setSiteRestricted).mock.invocationCallOrder.at(-1)!;

  beforeEach(() => {
    vi.mocked(setSiteRestricted).mockReset().mockResolvedValue(undefined);
  });

  it('PUBLIC -> MEMBERS writes the marker first, sets MEMBERS, clears the hash and bumps tokenVersion', async () => {
    const { db, update } = setup(makeSite({ plan: 'PREMIUM' }));
    await createCallerAs(db, 'user-1').site.setReadAccess({
      id: 'site-1',
      mode: 'MEMBERS',
    });
    expect(setSiteRestricted).toHaveBeenCalledTimes(1);
    expect(setSiteRestricted).toHaveBeenCalledWith('site-1', true);
    expect(markerOrder()).toBeLessThan(update.mock.invocationCallOrder[0]!);
    expect(update.mock.calls[0][0].data).toMatchObject({
      privacyMode: 'MEMBERS',
      accessPasswordHash: null,
      accessPasswordUpdatedAt: expect.any(Date),
      tokenVersion: { increment: 1 },
    });
  });

  it('PASSWORD -> MEMBERS keeps the marker, clears the hash and bumps tokenVersion', async () => {
    const { db, update } = setup(passwordSite());
    await createCallerAs(db, 'user-1').site.setReadAccess({
      id: 'site-1',
      mode: 'MEMBERS',
    });
    // Rewritten (idempotent) before the DB, so a missing marker is repaired.
    expect(setSiteRestricted).toHaveBeenCalledTimes(1);
    expect(setSiteRestricted).toHaveBeenCalledWith('site-1', true);
    expect(markerOrder()).toBeLessThan(update.mock.invocationCallOrder[0]!);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].data).toMatchObject({
      privacyMode: 'MEMBERS',
      accessPasswordHash: null,
      tokenVersion: { increment: 1 },
    });
  });

  it('MEMBERS -> PASSWORD needs a password and sets the hash', async () => {
    const { db, update } = setup(membersSite());
    const c = createCallerAs(db, 'user-1');
    await expect(
      c.site.setReadAccess({ id: 'site-1', mode: 'PASSWORD' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(update).not.toHaveBeenCalled();

    await c.site.setReadAccess({
      id: 'site-1',
      mode: 'PASSWORD',
      password: 'correct horse',
    });
    expect(setSiteRestricted).toHaveBeenCalledTimes(1);
    expect(setSiteRestricted).toHaveBeenCalledWith('site-1', true);
    expect(markerOrder()).toBeLessThan(update.mock.invocationCallOrder[0]!);
    const data = update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      privacyMode: 'PASSWORD',
      tokenVersion: { increment: 1 },
    });
    expect(await bcrypt.compare('correct horse', data.accessPasswordHash)).toBe(
      true,
    );
  });

  it('staying PASSWORD keeps the stored hash; a new password replaces it and bumps tokenVersion', async () => {
    const { db, update } = setup(passwordSite());
    const c = createCallerAs(db, 'user-1');
    await c.site.setReadAccess({ id: 'site-1', mode: 'PASSWORD' });
    expect(update.mock.calls[0][0].data.accessPasswordHash).toBe('oldhash');
    expect(update.mock.calls[0][0].data.tokenVersion).toBeUndefined();
    await c.site.setReadAccess({
      id: 'site-1',
      mode: 'PASSWORD',
      password: 'correct horse',
    });
    expect(update.mock.calls[1][0].data.accessPasswordHash).not.toBe('oldhash');
    expect(update.mock.calls[1][0].data.tokenVersion).toEqual({
      increment: 1,
    });
  });

  it('a stale hash on a non-PASSWORD site is never reused', async () => {
    const { db, update } = setup(
      makeSite({ plan: 'PREMIUM', accessPasswordHash: 'stale' }),
    );
    await expect(
      createCallerAs(db, 'user-1').site.setReadAccess({
        id: 'site-1',
        mode: 'PASSWORD',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(update).not.toHaveBeenCalled();
    expect(setSiteRestricted).not.toHaveBeenCalled();
  });

  it('refuses a password with any mode but PASSWORD', async () => {
    const { db, update } = setup(makeSite({ plan: 'PREMIUM' }));
    await expect(
      createCallerAs(db, 'user-1').site.setReadAccess({
        id: 'site-1',
        mode: 'MEMBERS',
        password: 'correct horse',
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(update).not.toHaveBeenCalled();
  });

  it('MEMBERS needs Feature.InvitedReaders; an unpaid site may only go PUBLIC', async () => {
    const free = setup(makeSite({ plan: 'FREE' }));
    const c = createCallerAs(free.db, 'user-1');
    await expect(
      c.site.setReadAccess({ id: 'site-1', mode: 'MEMBERS' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Closing your site to everyone else needs a Premium plan',
    });
    await expect(
      c.site.setReadAccess({
        id: 'site-1',
        mode: 'PASSWORD',
        password: 'correct horse',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(free.update).not.toHaveBeenCalled();
    expect(setSiteRestricted).not.toHaveBeenCalled();

    // A lapsed MEMBERS site can still be opened, and only opened.
    const lapsed = setup(membersSite('FREE'));
    const lc = createCallerAs(lapsed.db, 'user-1');
    await expect(
      lc.site.setReadAccess({
        id: 'site-1',
        mode: 'PASSWORD',
        password: 'correct horse',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await lc.site.setReadAccess({ id: 'site-1', mode: 'PUBLIC' });
    expect(lapsed.update.mock.calls[0][0].data).toMatchObject({
      privacyMode: 'PUBLIC',
      accessPasswordHash: null,
    });
    expect(setSiteRestricted).toHaveBeenCalledWith('site-1', false);
  });

  it('-> PUBLIC updates the DB first and reverts when the marker delete fails', async () => {
    const ok = setup(membersSite());
    await createCallerAs(ok.db, 'user-1').site.setReadAccess({
      id: 'site-1',
      mode: 'PUBLIC',
    });
    expect(ok.update.mock.calls[0][0].data).toMatchObject({
      privacyMode: 'PUBLIC',
      accessPasswordHash: null,
      tokenVersion: { increment: 1 },
    });
    expect(setSiteRestricted).toHaveBeenLastCalledWith('site-1', false);
    expect(ok.update.mock.invocationCallOrder[0]!).toBeLessThan(markerOrder());

    vi.mocked(setSiteRestricted).mockRejectedValue(
      new Error('marker store down'),
    );
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad = setup(passwordSite());
    await expect(
      createCallerAs(bad.db, 'user-1').site.setReadAccess({
        id: 'site-1',
        mode: 'PUBLIC',
      }),
    ).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: "Couldn't update file protection. Please try again.",
    });
    expect(bad.update.mock.calls[1][0].data).toMatchObject({
      privacyMode: 'PASSWORD',
      accessPasswordHash: 'oldhash',
      accessPasswordUpdatedAt: new Date(1000),
      tokenVersion: 4,
    });
    errSpy.mockRestore();
  });

  it('marker failure when closing a public site leaves the DB untouched', async () => {
    const { db, update } = setup(makeSite({ plan: 'PREMIUM' }));
    vi.mocked(setSiteRestricted).mockRejectedValue(
      new Error('marker store down'),
    );
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createCallerAs(db, 'user-1').site.setReadAccess({
        id: 'site-1',
        mode: 'MEMBERS',
      }),
    ).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: "Couldn't update file protection. Please try again.",
    });
    expect(update).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('closing: a DB failure after the marker write logs drift, hides the error and does not delete the marker', async () => {
    const db = createMockDb({ site: makeSite({ plan: 'PREMIUM' }) });
    (db.site as any).update = vi
      .fn()
      .mockRejectedValue(new Error('prisma: secret detail'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createCallerAs(db, 'user-1').site.setReadAccess({
        id: 'site-1',
        mode: 'PASSWORD',
        password: 'correct horse',
      }),
    ).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: "Couldn't update file protection. Please try again.",
    });
    expect(errSpy).toHaveBeenCalledWith(
      'DB/marker drift for site site-1: run scripts/sync-restricted-site-markers.ts',
      expect.any(Error),
    );
    expect(setSiteRestricted).toHaveBeenCalledTimes(1);
    expect(setSiteRestricted).toHaveBeenCalledWith('site-1', true);
    errSpy.mockRestore();
  });

  it('a failed revert logs drift and still throws the friendly error', async () => {
    const prev = passwordSite();
    const db = createMockDb({ site: prev });
    (db.site as any).update = vi
      .fn()
      .mockResolvedValueOnce(prev)
      .mockRejectedValueOnce(new Error('prisma: secret detail'));
    vi.mocked(setSiteRestricted).mockRejectedValue(
      new Error('marker store down'),
    );
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      createCallerAs(db, 'user-1').site.setReadAccess({
        id: 'site-1',
        mode: 'PUBLIC',
      }),
    ).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR',
      message: "Couldn't update file protection. Please try again.",
    });
    expect(errSpy).toHaveBeenCalledWith(
      'DB/marker drift for site site-1: run scripts/sync-restricted-site-markers.ts',
      expect.any(Error),
    );
    errSpy.mockRestore();
  });

  it('revalidates the site and branding cache tags', async () => {
    const { db } = setup(makeSite({ plan: 'PREMIUM' }));
    vi.mocked(revalidateTag).mockClear();
    await createCallerAs(db, 'user-1').site.setReadAccess({
      id: 'site-1',
      mode: 'MEMBERS',
    });
    expect(revalidateTag).toHaveBeenCalledWith('site-1');
    expect(revalidateTag).toHaveBeenCalledWith('site-1-branding');
  });

  it('editor cannot set read access (NOT_FOUND)', async () => {
    const { db, update } = setup(editorSite());
    await expect(
      createCallerAs(db, 'editor-2').site.setReadAccess({
        id: 'site-1',
        mode: 'PUBLIC',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(update).not.toHaveBeenCalled();
    expect(setSiteRestricted).not.toHaveBeenCalled();
  });
});

// gh-1148: Giscus falls back to the site's GitHub repo when config has no
// giscus.repo. Disconnecting GitHub (e.g. to publish from Obsidian) used to
// clear that repo and silently hide every comment.
describe('site.disconnectGitHub keeps comments working', () => {
  async function disconnect(configJson: unknown) {
    const db = createMockDb({ site: makeSite({ configJson }) });
    const update = vi.fn(async () => makeSite());
    (db.site as any).update = update;
    await createAuthenticatedCaller(db).site.disconnectGitHub({
      siteId: 'site-1',
    });
    return (update.mock.calls[0] as any)[0].data.configJson;
  }

  it('pins giscus.repo to the old GitHub repo when comments are on', async () => {
    const config = await disconnect({
      showComments: true,
      giscus: { repoId: 'R_x', categoryId: 'DIC_x' },
    });
    expect(config.giscus).toEqual({
      repo: 'user/repo',
      repoId: 'R_x',
      categoryId: 'DIC_x',
    });
  });

  it('keeps an explicit giscus.repo', async () => {
    const config = await disconnect({
      showComments: true,
      giscus: { repo: 'me/comments', repoId: 'R_x', categoryId: 'DIC_x' },
    });
    expect(config.giscus.repo).toBe('me/comments');
  });

  // showComments may live only in the site's config.json, so pin regardless
  it('pins giscus.repo even when the DB config has no comments settings', async () => {
    const config = await disconnect(null);
    expect(config.giscus).toEqual({ repo: 'user/repo' });
  });
});

describe('pull request previews', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    userId: 'user-1',
    plan: 'PREMIUM',
    privacyMode: 'PUBLIC',
    prPreviews: false,
    installationRepository: null,
    ...over,
  });
  const connected = {
    installationRepositoryId: 'repo-row',
    installationRepository: {
      repositoryFullName: 'acme/handbook',
      installation: { installationId: BigInt(1) },
    },
  };
  const call = (
    site: unknown,
    enabled: boolean,
    accounts = [{ providerAccountId: '583231' }],
  ) => {
    const db = {
      account: { findMany: vi.fn().mockResolvedValue(accounts) },
      site: {
        findUnique: vi.fn().mockResolvedValue(site),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const result = createAuthenticatedCaller(db as any).site.setPrPreviews({
      siteId: 'site-1',
      enabled,
    });
    return { db, result };
  };

  beforeEach(() => {
    vi.mocked(endPreviews).mockClear();
    vi.mocked(canPush).mockReset().mockResolvedValue(true);
  });

  it('can be turned on by an owner who can push to the repository', async () => {
    const { db, result } = call(row(connected), true);
    await expect(result).resolves.toEqual({ enabled: true });
    expect(canPush).toHaveBeenCalledWith('1', 'acme/handbook', '583231');
    // The signed-in user's own GitHub account, nobody else's.
    expect(db.account.findMany.mock.calls[0]?.[0].where).toEqual({
      userId: 'user-1',
      provider: 'github',
    });
  });

  it.each([
    [
      'cannot push',
      () => vi.mocked(canPush).mockResolvedValue(false),
      /Only someone who can push to acme\/handbook/,
    ],
    [
      'cannot be checked',
      () => vi.mocked(canPush).mockRejectedValue(new Error('502')),
      /try again/,
    ],
  ])('stays off when the owner %s', async (_, arrange, message) => {
    arrange();
    const { db, result } = call(row(connected), true);
    await expect(result).rejects.toThrow(message);
    expect(db.site.updateMany).not.toHaveBeenCalled();
  });

  it('is written only for the repository that was checked', async () => {
    const { db, result } = call(row(connected), true);
    db.site.updateMany.mockResolvedValue({ count: 0 }); // disconnected meanwhile
    await expect(result).rejects.toThrow(/connection has just changed/);
    expect(db.site.updateMany.mock.calls[0]?.[0].where).toEqual({
      id: 'site-1',
      installationRepositoryId: 'repo-row',
    });
  });

  it('one GitHub account that can push is enough', async () => {
    vi.mocked(canPush)
      .mockRejectedValueOnce(new Error('502'))
      .mockResolvedValueOnce(true);
    const { result } = call(row(connected), true, [
      { providerAccountId: '1' },
      { providerAccountId: '2' },
    ]);
    await expect(result).resolves.toEqual({ enabled: true });
  });

  it('stays off for an owner without a GitHub account', async () => {
    const { db, result } = call(row(connected), true, []);
    await expect(result).rejects.toThrow(/sign back in with GitHub/);
    expect(db.site.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['someone else', { ...connected, userId: 'user-2' }],
    ['a Free site', { ...connected, plan: 'FREE' }],
    ['a restricted site', { ...connected, privacyMode: 'MEMBERS' }],
    ['a site without GitHub', {}],
  ])('cannot be turned on by/for %s', async (_, over) => {
    const { db, result } = call(row(over), true);
    await expect(result).rejects.toThrow();
    expect(db.site.updateMany).not.toHaveBeenCalled();
  });

  // Otherwise previews could move, still on, to a repository nobody checked.
  it.each(['connectGitHub', 'reconnectSiteToGitHubApp'] as const)(
    '%s turns them off',
    async (action) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}')),
      );
      vi.mocked(checkIfBranchExists).mockResolvedValue(new Response());
      const connecting = action === 'connectGitHub';
      const update = vi.fn().mockResolvedValue({ id: 'site-1' });
      const caller = createAuthenticatedCaller({
        site: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'site-1',
            userId: 'user-1',
            ghRepository: connecting ? null : 'acme/handbook',
            ghBranch: connecting ? null : 'main',
            installationRepositoryId: null,
          }),
          update,
        },
        gitHubInstallationRepository: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'repo-row',
            installation: { installationId: BigInt(1) },
          }),
        },
      } as any);
      // What it returns is not at issue here.
      await (connecting
        ? caller.site.connectGitHub({
            siteId: 'site-1',
            ghRepository: 'acme/handbook',
            ghBranch: 'main',
            installationId: 'inst-1',
          })
        : caller.site.reconnectSiteToGitHubApp({ siteId: 'site-1' })
      ).catch(() => undefined);
      vi.unstubAllGlobals();
      expect(update.mock.calls[0]?.[0].data).toMatchObject({
        prPreviews: false,
      });
    },
  );

  it('can be turned off without push access, on any plan', async () => {
    vi.mocked(canPush).mockResolvedValue(false);
    const { result } = call(row({ plan: 'FREE', prPreviews: true }), false);
    await expect(result).resolves.toEqual({ enabled: false });
    expect(endPreviews).toHaveBeenCalledWith({ previewOfId: 'site-1' });
  });
});

describe('changing the root directory', () => {
  const sync = vi.mocked(triggerGitHubSyncWorkflow);
  const change = (over: Record<string, unknown> = {}, value = '/docs/') => {
    const update = vi.fn().mockResolvedValue({});
    const site = {
      id: 'site-1',
      userId: 'user-1',
      members: [],
      ghRepository: 'acme/handbook',
      ghBranch: 'main',
      rootDir: 'old',
      installationRepository: {
        repositoryFullName: 'acme/handbook',
        installation: { id: 'inst', installationId: BigInt(77) },
      },
      ...over,
    };
    const result = createAuthenticatedCaller({
      site: { findUnique: vi.fn().mockResolvedValue(site), update },
    } as any)
      .site.update({ id: 'site-1', key: SiteUpdateKey.rootDir, value })
      .then(
        () => null,
        (error: Error) => error,
      );
    return { update, result };
  };

  beforeEach(() => {
    sync.mockReset();
    vi.mocked(deleteProject).mockClear();
    vi.mocked(endPreviews).mockClear();
    vi.mocked(isSyncRunning).mockReset().mockResolvedValue(false);
    vi.mocked(checkRepoSource)
      .mockReset()
      .mockResolvedValue({ ok: true, branch: 'main', isPrivate: false });
  });

  it.each([
    ['is not in the repository', 'root_dir_not_found', /no folder "dcos"/],
    ['cannot be checked', 'github_unavailable', /nothing was changed/],
  ] as const)('is refused when the folder %s', async (_, code, message) => {
    vi.mocked(checkRepoSource).mockResolvedValue({
      ok: false,
      code,
      message: 'acme/handbook has no folder "dcos"',
    });
    const { update, result } = change({}, 'dcos');
    expect((await result)?.message).toMatch(message);
    expect(checkRepoSource).toHaveBeenCalledWith(
      { fullName: 'acme/handbook', installationDbId: 'inst' },
      'main',
      'dcos',
    );
    expect(sync).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each(['../secret', 'a/docs'])('refuses the path %s', async (value) => {
    const { update, result } = change({}, value);
    expect((await result)?.message).toMatch(/path inside the repository/);
    expect(sync).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('waits for a running sync', async () => {
    vi.mocked(isSyncRunning).mockResolvedValue(true);
    const { update, result } = change();
    expect((await result)?.message).toMatch(/still syncing/);
    expect(sync).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('syncs the new folder and saves it, without emptying the site', async () => {
    vi.mocked(checkRepoSource).mockResolvedValue({
      ok: true,
      branch: 'trunk', // renamed on GitHub
      isPrivate: false,
    });
    const { update, result } = change();
    await result; // what it returns is not at issue here
    expect(sync).toHaveBeenCalledWith(
      expect.objectContaining({
        rootDir: 'docs',
        ghBranch: 'trunk',
        githubInstallationId: '77',
      }),
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'site-1' },
      data: { rootDir: 'docs', ghBranch: 'trunk' },
    });
    // Open previews still show the old folder.
    expect(endPreviews).toHaveBeenCalledWith({ previewOfId: 'site-1' });
    expect(deleteProject).not.toHaveBeenCalled();
  });

  it.each([
    ['lost its GitHub link', { installationRepository: null }],
    ['never had one', { installationRepository: null, ghRepository: null }],
  ])('is refused when the site %s', async (_, over) => {
    const { update, result } = change(over);
    expect((await result)?.message).toMatch(/isn't connected to GitHub/);
    expect(sync).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(deleteProject).not.toHaveBeenCalled();
  });

  it('changes nothing when the sync cannot start', async () => {
    sync.mockRejectedValue(new Error('503'));
    const { update, result } = change();
    expect(await result).not.toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(deleteProject).not.toHaveBeenCalled();
  });
});
