import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({
  env: {
    ANONYMOUS_JWT_SECRET: 'test-secret',
    NEXT_PUBLIC_SITE_DOMAIN: 'flowershow.me',
    NEXT_PUBLIC_HOME_DOMAIN: 'flowershow.app',
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    MCP_ANON_HOURLY_LIMIT: undefined as string | undefined,
  },
}));
vi.mock('@/env.mjs', () => mockEnv);
vi.mock('@/lib/anon-site', () => ({ createAnonSite: vi.fn() }));
vi.mock('@/app/api/sites/id/[siteId]/sync/route', () => ({ POST: vi.fn() }));
vi.mock('@/app/api/sites/id/[siteId]/status/route', () => ({ GET: vi.fn() }));
vi.mock('@/app/api/sites/id/[siteId]/route', () => ({ DELETE: vi.fn() }));
vi.mock('@/app/api/sites/route', () => ({ POST: vi.fn() }));
vi.mock('@/lib/claim-anon-site', () => ({ claimAnonSite: vi.fn() }));
vi.mock('next/cache', () => ({ revalidateTag: vi.fn() }));
vi.mock('@/server/db', () => ({
  default: {
    site: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    blob: { findMany: vi.fn() },
    publishFile: { findMany: vi.fn() },
  },
}));
vi.mock('@/lib/content-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/content-store')>()),
  fetchFile: vi.fn(),
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({ capture: vi.fn(), shutdown: vi.fn() }),
}));
vi.mock('./limits', () => ({
  checkAnonCreateLimits: vi.fn(async () => null),
  checkAnonUpdateLimit: vi.fn(async () => true),
  reportGlobalLimitReached: vi.fn(async () => {}),
  signInHint: () => 'SIGN_IN_HINT',
  MCP_ANON_LIMITS: { perCaller: 10, perIp: 10, perSiteUpdates: 60 },
}));

import { DELETE as siteDELETE } from '@/app/api/sites/id/[siteId]/route';
import { GET as statusGET } from '@/app/api/sites/id/[siteId]/status/route';
import { POST as syncPOST } from '@/app/api/sites/id/[siteId]/sync/route';
import { POST as createSitePOST } from '@/app/api/sites/route';
import { hashIp } from '@/lib/anon-rate-limit';
import { createAnonSite } from '@/lib/anon-site';
import {
  ANONYMOUS_USER_ID,
  generateSiteClaimToken,
} from '@/lib/anonymous-user';
import { claimAnonSite } from '@/lib/claim-anon-site';
import { fetchFile } from '@/lib/content-store';
import prisma from '@/server/db';
import {
  DELETE_CONFIRM_TTL_SECONDS,
  MCP_ANON_BUCKET,
  realMcpDeps,
} from './deps';
import { mcpInternalCaller } from './internal-request';
import {
  checkAnonCreateLimits,
  checkAnonUpdateLimit,
  reportGlobalLimitReached,
} from './limits';
import { ApiError, PublishError } from './publish';
import { READ_FILE_MAX_BYTES } from './server';

const create = createAnonSite as ReturnType<typeof vi.fn>;
const sync = syncPOST as ReturnType<typeof vi.fn>;
const status = statusGET as ReturnType<typeof vi.fn>;
const createSite = createSitePOST as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.env.MCP_ANON_HOURLY_LIMIT = undefined;
});

const MERGE = { mode: 'merge' as const, delete: [] };

describe('realMcpDeps', () => {
  it('creates anonymous sites in one shared MCP bucket (chat apps call from their own IPs)', async () => {
    create.mockResolvedValue({ ok: true, site: { siteId: 's1' } });
    await realMcpDeps().createAnonSite();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: hashIp(MCP_ANON_BUCKET), limit: 100 }),
    );
  });

  it('reads the MCP hourly limit from the environment', async () => {
    mockEnv.env.MCP_ANON_HOURLY_LIMIT = '7';
    create.mockResolvedValue({ ok: true, site: { siteId: 's1' } });
    await realMcpDeps().createAnonSite();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ limit: 7 }));
  });

  it('turns a refused create into an ApiError', async () => {
    create.mockResolvedValue({
      ok: false,
      status: 503,
      error: 'anon_disabled',
      message: 'off',
    });
    await expect(realMcpDeps().createAnonSite()).rejects.toMatchObject({
      status: 503,
      message: 'off',
    });
  });

  it('alerts and adds the sign-in hint when the global bucket runs out', async () => {
    create.mockImplementation(async (opts) => ({
      ok: false,
      status: 429,
      error: 'rate_limited',
      message: opts.rateLimitedMessage,
    }));
    const err = await realMcpDeps()
      .createAnonSite()
      .catch((e) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect(err.message).toContain('SIGN_IN_HINT');
    expect(reportGlobalLimitReached).toHaveBeenCalledWith(100);
  });

  it('checks per-caller limits before the global bucket', async () => {
    const caller = { ip: '1.2.3.4', callerId: 'session:s1' };
    vi.mocked(checkAnonCreateLimits).mockResolvedValueOnce('caller');
    const err = await realMcpDeps(caller)
      .createAnonSite()
      .catch((e) => e);
    expect(checkAnonCreateLimits).toHaveBeenCalledWith(caller);
    expect(err).toBeInstanceOf(PublishError);
    expect(err.message).toMatch(/too many new anonymous sites/);
    expect(err.message).toContain('SIGN_IN_HINT');
    expect(create).not.toHaveBeenCalled();
  });

  it('limits publishes to an anonymous site per site', async () => {
    const token = generateSiteClaimToken('site-1', 'anon-1');
    vi.mocked(checkAnonUpdateLimit).mockResolvedValueOnce(false);
    const err = await realMcpDeps()
      .sync('site-1', [], { claimToken: token }, MERGE)
      .catch((e) => e);
    expect(checkAnonUpdateLimit).toHaveBeenCalledWith('site-1');
    expect(err).toBeInstanceOf(PublishError);
    expect(sync).not.toHaveBeenCalled();
  });

  it("does not count a claim token for another site against this site's limit", async () => {
    sync.mockResolvedValue(NextResponse.json({ toUpload: [], toUpdate: [] }));
    const token = generateSiteClaimToken('site-other', 'anon-1');
    await realMcpDeps().sync('site-1', [], { claimToken: token }, MERGE);
    await realMcpDeps().sync('site-1', [], { userId: 'u1' }, MERGE);
    expect(checkAnonUpdateLimit).not.toHaveBeenCalled();
  });

  it('calls the sync route in-process with the claim token, file list, mode and deletes', async () => {
    sync.mockResolvedValue(NextResponse.json({ toUpload: [], toUpdate: [] }));
    const files = [{ path: 'a.md', size: 1, sha: 'x' }];
    await realMcpDeps().sync(
      'site-1',
      files,
      { claimToken: 'fs_claim_t' },
      { mode: 'merge', delete: ['old.md'] },
    );
    const [req, ctx] = sync.mock.calls[0] ?? [];
    expect(req.headers.get('authorization')).toBe('Bearer fs_claim_t');
    expect(mcpInternalCaller(req)).toEqual({});
    expect(await req.json()).toEqual({
      files,
      mode: 'merge',
      delete: ['old.md'],
    });
    expect(await ctx.params).toEqual({ siteId: 'site-1' });
  });

  it('sends the GitHub sync opt-in header only when asked, and keeps the 409 details', async () => {
    sync.mockResolvedValue(NextResponse.json({ toUpload: [], toUpdate: [] }));
    await realMcpDeps().sync('site-1', [], { userId: 'u1' }, MERGE);
    await realMcpDeps().sync(
      'site-1',
      [],
      { userId: 'u1' },
      { ...MERGE, overwriteGithubSync: true },
    );
    const [plain] = sync.mock.calls[0] ?? [];
    const [optIn] = sync.mock.calls[1] ?? [];
    expect(
      plain.headers.get('X-Flowershow-Allow-GitHub-Sync-Overwrite'),
    ).toBeNull();
    expect(optIn.headers.get('X-Flowershow-Allow-GitHub-Sync-Overwrite')).toBe(
      'true',
    );

    sync.mockResolvedValue(
      NextResponse.json(
        {
          error: 'github_sync_conflict',
          message: 'm',
          repository: 'alice/notes',
        },
        { status: 409 },
      ),
    );
    const err = await realMcpDeps()
      .sync('site-1', [], { userId: 'u1' }, MERGE)
      .catch((e) => e);
    expect(err).toMatchObject({
      status: 409,
      code: 'github_sync_conflict',
      data: expect.objectContaining({ repository: 'alice/notes' }),
    });
  });

  it('sends a dry run as ?dryRun=true without counting it against the site limit', async () => {
    sync.mockResolvedValue(NextResponse.json({ toUpload: [], toUpdate: [] }));
    const token = generateSiteClaimToken('site-1', 'anon-1');
    await realMcpDeps().sync(
      'site-1',
      [],
      { claimToken: token },
      { mode: 'replace', delete: [], dryRun: true },
    );
    const [req] = sync.mock.calls[0] ?? [];
    expect(req.nextUrl.searchParams.get('dryRun')).toBe('true');
    expect(checkAnonUpdateLimit).not.toHaveBeenCalled();
  });

  it('acts for a signed-in user with the in-process marker, never forwarding a bearer', async () => {
    sync.mockResolvedValue(NextResponse.json({ toUpload: [], toUpdate: [] }));
    await realMcpDeps().sync('site-1', [], { userId: 'u1' }, MERGE);
    const [req] = sync.mock.calls[0] ?? [];
    expect(req.headers.get('authorization')).toBeNull();
    expect(mcpInternalCaller(req)).toEqual({ userId: 'u1' });
  });

  it('creates account sites through POST /api/sites, never overwriting on a name clash', async () => {
    createSite
      .mockResolvedValueOnce(
        NextResponse.json({ error: 'site_exists' }, { status: 409 }),
      )
      .mockResolvedValueOnce(
        NextResponse.json(
          { site: { id: 's9', url: 'https://notes-2-alice.flowershow.me' } },
          { status: 201 },
        ),
      );
    const site = await realMcpDeps().createUserSite('u1', 'notes');
    expect(site).toEqual({
      siteId: 's9',
      liveUrl: 'https://notes-2-alice.flowershow.me',
    });
    const bodies = await Promise.all(
      createSite.mock.calls.map(([r]) => r.clone().json()),
    );
    expect(bodies).toEqual([
      { projectName: 'notes' },
      { projectName: 'notes-2' },
    ]);
    for (const [r] of createSite.mock.calls) {
      expect(mcpInternalCaller(r)).toEqual({ userId: 'u1' });
      expect(r.headers.get('authorization')).toBeNull();
    }
  });

  it('maps a sync error response to ApiError with its status', async () => {
    sync.mockResolvedValue(
      NextResponse.json({ error: 'claimed', message: 'm' }, { status: 409 }),
    );
    const err = await realMcpDeps()
      .sync('site-1', [], { claimToken: 'fs_claim_t' }, MERGE)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'claimed' });
  });

  it('polls the status of the given publish in-process with the claim token', async () => {
    status.mockResolvedValue(NextResponse.json({ status: 'complete' }));
    expect(
      await realMcpDeps().status(
        'site-1',
        { claimToken: 'fs_claim_t' },
        'pub-1',
      ),
    ).toEqual({
      status: 'complete',
    });
    expect(status.mock.calls[0]?.[0].nextUrl.search).toBe('?publishId=pub-1');
    expect(status.mock.calls[0]?.[0].headers.get('authorization')).toBe(
      'Bearer fs_claim_t',
    );
  });

  describe('claimSite', () => {
    const claim = claimAnonSite as unknown as Mock;
    const findUnique = prisma.site.findUnique as unknown as Mock;
    const updateMany = prisma.site.updateMany as unknown as Mock;
    const findBlobs = prisma.blob.findMany as unknown as Mock;
    const fetch = fetchFile as unknown as Mock;
    const claimed = () => {
      claim.mockResolvedValue({
        ok: true,
        site: { id: 'site-1', projectName: 'qjgzkm9g', userId: 'u1' },
        method: 'link',
      });
      findUnique.mockResolvedValue({
        id: 'site-1',
        projectName: 'Sweet Crumbs Bakery',
        customDomain: null,
        subdomain: 'qjgzkm9g-anon',
        user: { username: 'alice' },
      });
      return generateSiteClaimToken('site-1', 'anon-1');
    };

    beforeEach(() => {
      findBlobs.mockResolvedValue([]);
      updateMany.mockResolvedValue({ count: 1 });
    });

    it('refuses a claim token for another site without touching the database', async () => {
      const token = generateSiteClaimToken('site-other', 'anon-1');
      await expect(
        realMcpDeps().claimSite('u1', 'site-1', token),
      ).rejects.toMatchObject({ status: 403 });
      expect(claim).not.toHaveBeenCalled();
    });

    it('claims through the shared atomic claimAnonSite and returns the site URL', async () => {
      const token = generateSiteClaimToken('site-1', 'anon-1');
      claim.mockResolvedValue({
        ok: true,
        site: { id: 'site-1', projectName: 'p', userId: 'u1' },
        method: 'link',
      });
      findUnique.mockResolvedValue({
        id: 'site-1',
        projectName: 'p',
        customDomain: null,
        subdomain: 'p-anon',
        user: { username: 'alice' },
      });
      const site = await realMcpDeps().claimSite('u1', 'site-1', token);
      expect(claim).toHaveBeenCalledWith({
        siteId: 'site-1',
        userId: 'u1',
        claimToken: token,
      });
      expect(site).toMatchObject({ siteId: 'site-1', name: 'p' });
    });

    it('explains an already-claimed site', async () => {
      const token = generateSiteClaimToken('site-1', 'anon-1');
      claim.mockResolvedValue({ ok: false, status: 409, error: 'x' });
      await expect(
        realMcpDeps().claimSite('u1', 'site-1', token),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringMatching(/already/),
      });
    });

    it("renames the claimed site after its home page's title, keeping its URL", async () => {
      const token = claimed();
      findBlobs.mockResolvedValue([
        { path: 'README.md', size: 20 },
        { path: 'index.html', size: 200 },
      ]);
      fetch.mockResolvedValue(
        '<html><head><title>Sweet Crumbs Bakery</title></head><body><h1>Welcome</h1></body></html>',
      );
      const site = await realMcpDeps().claimSite('u1', 'site-1', token);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith({
        projectId: 'site-1',
        path: 'index.html',
      });
      // Only the name changes: the subdomain (and so the URL) is untouched.
      expect(updateMany).toHaveBeenCalledExactlyOnceWith({
        where: { id: 'site-1', userId: 'u1' },
        data: { projectName: 'Sweet Crumbs Bakery' },
      });
      expect(revalidateTag).toHaveBeenCalledWith('site-1');
      expect(site).toEqual({
        siteId: 'site-1',
        name: 'Sweet Crumbs Bakery',
        url: 'https://qjgzkm9g-anon.flowershow.me',
      });
    });

    it('adds a suffix when the account already has a site with that name', async () => {
      const token = claimed();
      findBlobs.mockResolvedValue([{ path: 'index.md', size: 20 }]);
      fetch.mockResolvedValue('# Sweet Crumbs Bakery\n');
      updateMany.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'x',
        }),
      );
      await realMcpDeps().claimSite('u1', 'site-1', token);
      expect(updateMany.mock.calls.map(([a]) => a.data.projectName)).toEqual([
        'Sweet Crumbs Bakery',
        'Sweet Crumbs Bakery-2',
      ]);
    });

    it('keeps the name when the home page has no heading', async () => {
      const token = claimed();
      findBlobs.mockResolvedValue([{ path: 'index.html', size: 20 }]);
      fetch.mockResolvedValue('<p>hello</p>');
      await realMcpDeps().claimSite('u1', 'site-1', token);
      expect(updateMany).not.toHaveBeenCalled();
    });

    it('still claims the site when renaming fails', async () => {
      const token = claimed();
      findBlobs.mockResolvedValue([{ path: 'index.md', size: 20 }]);
      fetch.mockResolvedValue('# Bakery\n');
      updateMany.mockRejectedValue(new Error('db down'));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      await expect(
        realMcpDeps().claimSite('u1', 'site-1', token),
      ).resolves.toMatchObject({ siteId: 'site-1' });
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });
  });

  describe('listFiles and readFile', () => {
    const findSite = prisma.site.findUnique as ReturnType<typeof vi.fn>;
    const findBlobs = prisma.blob.findMany as ReturnType<typeof vi.fn>;
    const findPublishFiles = prisma.publishFile.findMany as ReturnType<
      typeof vi.fn
    >;
    const fetch = fetchFile as ReturnType<typeof vi.fn>;
    const at = new Date('2026-11-01T10:00:00.000Z');
    const blob = (path: string, size = 10) => ({
      path,
      size,
      sha: `sha-${path}`,
      updatedAt: at,
    });
    const NOT_FOUND = {
      status: 404,
      message:
        'Site not found among the sites you can edit. Use list-sites to see them.',
    };

    beforeEach(() => {
      findSite.mockResolvedValue({ userId: 'u1', plan: 'FREE', members: [] });
      findBlobs.mockResolvedValue([blob('index.md'), blob('about.md')]);
      findPublishFiles.mockResolvedValue([]);
    });

    it("lists the owner's files sorted by path, from that site only", async () => {
      const files = await realMcpDeps().listFiles('u1', 'site-1');
      expect(findSite).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'site-1' } }),
      );
      expect(findBlobs).toHaveBeenCalledWith(
        expect.objectContaining({ where: { siteId: 'site-1' } }),
      );
      expect(files).toEqual([
        { path: 'about.md', size: 10, updatedAt: at.toISOString() },
        { path: 'index.md', size: 10, updatedAt: at.toISOString() },
      ]);
    });

    it('leaves out a file a recent publish deleted (Blob row not yet removed)', async () => {
      findPublishFiles.mockResolvedValue([
        {
          path: 'about.md',
          status: 'success',
          changeType: 'deleted',
          publish: { startedAt: new Date(at.getTime() + 1000) },
        },
      ]);
      const files = await realMcpDeps().listFiles('u1', 'site-1');
      expect(files.map((f) => f.path)).toEqual(['index.md']);
    });

    it.each([
      ["another user's site", { userId: 'u2', plan: 'FREE', members: [] }],
      [
        'an anonymous site',
        { userId: ANONYMOUS_USER_ID, plan: 'FREE', members: [] },
      ],
      [
        'a site the user was removed from as editor',
        { userId: 'u2', plan: 'PREMIUM', members: [] },
      ],
      ['a missing site', null],
    ])('refuses %s with the same 404, reading nothing', async (_l, site) => {
      findSite.mockResolvedValue(site);
      await expect(
        realMcpDeps().listFiles('u1', 'site-1'),
      ).rejects.toMatchObject(NOT_FOUND);
      await expect(
        realMcpDeps().readFile('u1', 'site-1', 'index.md'),
      ).rejects.toMatchObject(NOT_FOUND);
      expect(findBlobs).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    });

    it.each(['VIEWER', 'COMMENTER'])(
      'a %s member cannot listFiles (404 not_found)',
      async (role) => {
        findSite.mockResolvedValue({
          userId: 'owner',
          plan: 'PREMIUM',
          members: [{ userId: 'u1', role }],
        });
        await expect(
          realMcpDeps().listFiles('u1', 'site-1'),
        ).rejects.toMatchObject(NOT_FOUND);
        expect(findBlobs).not.toHaveBeenCalled();
      },
    );

    it('lets a Premium editor list files', async () => {
      findSite.mockResolvedValue({
        userId: 'owner',
        plan: 'PREMIUM',
        members: [{ userId: 'u1', role: 'ADMIN' }],
      });
      await expect(
        realMcpDeps().listFiles('u1', 'site-1'),
      ).resolves.toHaveLength(2);
    });

    it('tells a lapsed editor the plan lapsed, not "not found"', async () => {
      findSite.mockResolvedValue({
        userId: 'owner',
        plan: 'FREE',
        members: [{ userId: 'u1', role: 'ADMIN' }],
      });
      await expect(
        realMcpDeps().readFile('u1', 'site-1', 'index.md'),
      ).rejects.toMatchObject({ status: 403, code: 'premium_required' });
      expect(findBlobs).not.toHaveBeenCalled();
    });

    it("reads a text file from the site's storage", async () => {
      fetch.mockResolvedValue('# Home');
      await expect(
        realMcpDeps().readFile('u1', 'site-1', 'index.md'),
      ).resolves.toBe('# Home');
      expect(fetch).toHaveBeenCalledWith({
        projectId: 'site-1',
        path: 'index.md',
      });
    });

    it('only reads paths the site has, never an arbitrary storage key', async () => {
      await expect(
        realMcpDeps().readFile('u1', 'site-1', '../site-2/main/raw/index.md'),
      ).rejects.toMatchObject({
        status: 404,
        message: expect.stringMatching(/list-files/),
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('refuses binary files and files over the size limit', async () => {
      findBlobs.mockResolvedValue([
        blob('logo.png'),
        blob('big.md', READ_FILE_MAX_BYTES + 1),
      ]);
      await expect(
        realMcpDeps().readFile('u1', 'site-1', 'logo.png'),
      ).rejects.toMatchObject({ status: 415 });
      await expect(
        realMcpDeps().readFile('u1', 'site-1', 'big.md'),
      ).rejects.toMatchObject({ status: 413 });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('reports a file missing from storage as not found', async () => {
      fetch.mockResolvedValue(null);
      await expect(
        realMcpDeps().readFile('u1', 'site-1', 'index.md'),
      ).rejects.toBeInstanceOf(ApiError);
    });
  });
  describe('deleteSite', () => {
    const findSite = prisma.site.findUnique as unknown as Mock;
    const findBlobs = prisma.blob.findMany as unknown as Mock;
    const findPublishFiles = prisma.publishFile.findMany as unknown as Mock;
    const remove = siteDELETE as unknown as Mock;
    const site = (over: Record<string, unknown> = {}) => ({
      id: 'site-1',
      userId: 'u1',
      projectName: 'notes',
      customDomain: null,
      customDomainLiveAt: null,
      subdomain: 'notes-alice',
      user: { username: 'alice' },
      subscription: null,
      _count: { members: 0, invites: 0 },
      ...over,
    });
    /** The first call: deletes nothing, returns the token for the second. */
    const tokenFor = async (userId = 'u1', siteId = 'site-1') => {
      const first = await realMcpDeps().deleteSite(userId, siteId, undefined);
      return first.confirmToken as string;
    };

    beforeEach(() => {
      findSite.mockResolvedValue(site());
      findBlobs.mockResolvedValue([
        { path: 'index.md', sha: 'a', size: 10, updatedAt: new Date() },
        { path: 'about.md', sha: 'b', size: 10, updatedAt: new Date() },
      ]);
      findPublishFiles.mockResolvedValue([]);
      remove.mockResolvedValue(
        NextResponse.json({ success: true, message: 'ok', deletedFiles: 2 }),
      );
    });

    it('deletes nothing without a token, and says what would go', async () => {
      const first = await realMcpDeps().deleteSite('u1', 'site-1', undefined);
      expect(first).toMatchObject({
        siteId: 'site-1',
        name: 'notes',
        url: 'https://notes-alice.flowershow.me',
        fileCount: 2,
        deleted: false,
      });
      expect(first.confirmToken).toEqual(expect.any(String));
      expect(remove).not.toHaveBeenCalled();
    });

    it('deletes through the DELETE route, as that user, with the token from the first call', async () => {
      const token = await tokenFor();
      const result = await realMcpDeps().deleteSite('u1', 'site-1', token);
      expect(result).toMatchObject({ siteId: 'site-1', deleted: true });
      expect(result.confirmToken).toBeUndefined();
      expect(remove).toHaveBeenCalledTimes(1);
      const [req, ctx] = remove.mock.calls[0] ?? [];
      expect(req.method).toBe('DELETE');
      expect(new URL(req.url).pathname).toBe('/api/sites/id/site-1');
      expect(req.headers.get('authorization')).toBeNull();
      expect(mcpInternalCaller(req)).toEqual({ userId: 'u1' });
      expect(await ctx.params).toEqual({ siteId: 'site-1' });
    });

    it.each([
      ['a made-up token', async () => 'abc.def.ghi'],
      [
        "another user's token for their own site",
        async () => {
          findSite.mockResolvedValueOnce(site({ userId: 'u2' }));
          return tokenFor('u2', 'site-1');
        },
      ],
      [
        'a token for another site of the same user',
        async () => {
          findSite.mockResolvedValueOnce(site({ id: 'site-2' }));
          return tokenFor('u1', 'site-2');
        },
      ],
      [
        "the site's claim token",
        async () => generateSiteClaimToken('site-1', 'u1'),
      ],
      [
        'the same claims signed with the secret itself',
        async () =>
          jwt.sign({ siteId: 'site-1' }, 'test-secret', { subject: 'u1' }),
      ],
    ])('does not accept %s', async (_label, makeToken) => {
      const token = await makeToken();
      const result = await realMcpDeps().deleteSite('u1', 'site-1', token);
      expect(result.deleted).toBe(false);
      expect(result.confirmToken).toEqual(expect.any(String));
      expect(remove).not.toHaveBeenCalled();
    });

    it('stops accepting a token after 15 minutes', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-12-30T10:00:00Z'));
        const token = await tokenFor();
        vi.setSystemTime(
          new Date(
            Date.parse('2026-12-30T10:00:00Z') +
              (DELETE_CONFIRM_TTL_SECONDS + 5) * 1000,
          ),
        );
        const late = await realMcpDeps().deleteSite('u1', 'site-1', token);
        expect(late.deleted).toBe(false);
        expect(remove).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ['a missing site', null],
      ["someone else's site", site({ userId: 'u2' })],
      ['an unclaimed anonymous site', site({ userId: ANONYMOUS_USER_ID })],
    ])('reports %s as not found, even with a token', async (_label, row) => {
      const token = await tokenFor();
      findSite.mockResolvedValue(row);
      for (const confirm of [undefined, token]) {
        await expect(
          realMcpDeps().deleteSite('u1', 'site-1', confirm),
        ).rejects.toMatchObject({
          status: 404,
          message: expect.stringMatching(
            /^Site not found among the sites you own/,
          ),
        });
      }
      expect(remove).not.toHaveBeenCalled();
    });

    it.each([
      ['a custom domain', { customDomain: 'notes.example.com' }],
      ['a paid subscription', { subscription: { status: 'active' } }],
      ['a paid subscription', { subscription: { status: 'past_due' } }],
      ['people invited to it', { _count: { members: 2, invites: 0 } }],
      ['people invited to it', { _count: { members: 0, invites: 1 } }],
    ])('sends a site with %s to the dashboard (%o)', async (reason, over) => {
      const token = await tokenFor();
      findSite.mockResolvedValue(site(over));
      for (const confirm of [undefined, token]) {
        const refusal = await realMcpDeps()
          .deleteSite('u1', 'site-1', confirm)
          .catch((err) => err);
        expect(refusal).toMatchObject({ status: 409 });
        expect(refusal.message).toContain(`has ${reason}, so it can't be`);
        expect(refusal.message).toContain(
          'https://cloud.flowershow.app/site/site-1/settings#danger',
        );
      }
      expect(remove).not.toHaveBeenCalled();
    });

    it('deletes a site whose subscription was cancelled', async () => {
      findSite.mockResolvedValue(
        site({ subscription: { status: 'canceled' } }),
      );
      const token = await tokenFor();
      const result = await realMcpDeps().deleteSite('u1', 'site-1', token);
      expect(result.deleted).toBe(true);
    });

    it('says the call can be repeated when the route fails part-way', async () => {
      const token = await tokenFor();
      remove.mockResolvedValue(
        NextResponse.json(
          { error: 'internal_error', message: 'Failed to delete site' },
          { status: 500 },
        ),
      );
      await expect(
        realMcpDeps().deleteSite('u1', 'site-1', token),
      ).rejects.toMatchObject({
        status: 500,
        message: expect.stringMatching(
          /did not finish.*files may already be gone.*again with the same siteId and confirmToken/,
        ),
      });
      // The token still works for the retry.
      remove.mockResolvedValue(
        NextResponse.json({ success: true, message: 'ok', deletedFiles: 0 }),
      );
      const retry = await realMcpDeps().deleteSite('u1', 'site-1', token);
      expect(retry.deleted).toBe(true);
    });
  });

  describe('listSites', () => {
    it('listSites returns access and keeps role owner|editor', async () => {
      const findMany = prisma.site.findMany as ReturnType<typeof vi.fn>;
      findMany.mockResolvedValue([
        {
          id: 's1',
          userId: 'u1',
          projectName: 'notes',
          customDomain: null,
          subdomain: 'notes-alice',
          plan: 'FREE',
          members: [],
          user: { username: 'alice' },
          publishes: [],
        },
        {
          id: 's2',
          userId: 'u2',
          projectName: 'notes',
          customDomain: null,
          subdomain: 'notes-bob',
          plan: 'PREMIUM',
          members: [{ userId: 'u1', role: 'ADMIN' }],
          user: { username: 'bob' },
          publishes: [{ startedAt: new Date('2026-10-18T09:00:00.000Z') }],
        },
        {
          id: 's3',
          userId: 'u3',
          projectName: 'lapsed',
          customDomain: null,
          subdomain: 'lapsed-cy',
          plan: 'FREE',
          members: [{ userId: 'u1', role: 'ADMIN' }],
          user: { username: 'cy' },
          publishes: [],
        },
        {
          id: 's4',
          userId: 'u4',
          projectName: 'readonly',
          customDomain: null,
          subdomain: 'readonly-di',
          plan: 'PREMIUM',
          members: [{ userId: 'u1', role: 'VIEWER' }],
          user: { username: 'di' },
          publishes: [],
        },
      ]);
      const sites = await realMcpDeps().listSites('u1');
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { userId: 'u1' },
              {
                members: {
                  some: { userId: 'u1', role: { in: ['ADMIN', 'EDITOR'] } },
                },
              },
            ],
          },
        }),
      );
      expect(sites).toEqual([
        expect.objectContaining({
          siteId: 's1',
          role: 'owner',
          access: 'owner',
          owner: 'alice',
          lastPublishedAt: null,
        }),
        expect.objectContaining({
          siteId: 's2',
          role: 'editor',
          access: 'admin',
          owner: 'bob',
          lastPublishedAt: '2026-10-18T09:00:00.000Z',
        }),
      ]);
    });
  });
});
