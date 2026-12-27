import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gitBlobSha } from './git-sha';
import {
  ApiError,
  MAX_FILES,
  MAX_TOTAL_BYTES,
  type PublishDeps,
  PublishError,
  publish,
  siteNameFor,
} from './publish';

const ANON = {
  siteId: 'site-1',
  projectName: 'p',
  liveUrl: 'https://p-anon.flowershow.me',
  claimToken: 'fs_claim_new',
  claimUrl: 'https://flowershow.app/claim?siteId=site-1#token=fs_claim_new',
  expiresAt: '2026-10-09T12:00:00.000Z',
};

function makeDeps(over: Partial<PublishDeps> = {}): PublishDeps {
  return {
    createAnonSite: vi.fn().mockResolvedValue(ANON),
    createUserSite: vi.fn().mockResolvedValue({
      siteId: 'site-new',
      liveUrl: 'https://my-notes-alice.flowershow.me',
    }),
    sync: vi.fn().mockImplementation(async (_siteId, files) => ({
      toUpload: files.map((f: { path: string }) => ({
        path: f.path,
        uploadUrl: `https://upload/${f.path}`,
        contentType: 'text/html',
      })),
      toUpdate: [],
      deleted: [],
      unchanged: [],
      summary: {
        toUpload: files.length,
        toUpdate: 0,
        deleted: 0,
        unchanged: 0,
      },
      publishId: 'pub-1',
    })),
    upload: vi.fn().mockResolvedValue(undefined),
    status: vi.fn().mockResolvedValue({ status: 'complete' }),
    siteUrl: vi.fn().mockResolvedValue('https://notes-alice.flowershow.me'),
    sleep: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}

const html = { path: 'index.html', content: '<h1>hi</h1>' };
const MERGE = { mode: 'merge', delete: [] };
let deps: PublishDeps;
beforeEach(() => {
  deps = makeDeps();
});

describe('publish (anonymous)', () => {
  it('creates a site, syncs with git blob shas, uploads, waits, and returns the claim link', async () => {
    const png = Buffer.from([1, 2, 3]);
    const res = await publish(
      {
        files: [
          html,
          { path: 'img/logo.png', contentBase64: png.toString('base64') },
        ],
      },
      { kind: 'anon' },
      deps,
    );

    expect(deps.createAnonSite).toHaveBeenCalledTimes(1);
    expect(deps.sync).toHaveBeenCalledWith(
      'site-1',
      [
        {
          path: 'index.html',
          size: 11,
          sha: gitBlobSha(new TextEncoder().encode('<h1>hi</h1>')),
        },
        { path: 'img/logo.png', size: 3, sha: gitBlobSha(png) },
      ],
      { claimToken: 'fs_claim_new' },
      MERGE,
    );
    expect(deps.upload).toHaveBeenCalledTimes(2);
    expect(deps.upload).toHaveBeenCalledWith(
      'https://upload/img/logo.png',
      new Uint8Array(png),
      'text/html',
      'pub-1',
    );
    expect(deps.status).toHaveBeenCalledWith(
      'site-1',
      { claimToken: 'fs_claim_new' },
      'pub-1',
    );
    expect(res).toMatchObject({
      liveUrl: ANON.liveUrl,
      siteId: 'site-1',
      claimUrl: ANON.claimUrl,
      claimToken: 'fs_claim_new',
      expiresAt: ANON.expiresAt,
    });
    expect(res.message).toContain(ANON.claimUrl);
    expect(res.message).toContain('7 days');
  });

  it('updates an existing anonymous site with its claim token', async () => {
    const res = await publish(
      { files: [html], siteId: 'site-9', claimToken: 'fs_claim_old' },
      { kind: 'anon' },
      deps,
    );
    expect(deps.createAnonSite).not.toHaveBeenCalled();
    expect(deps.sync).toHaveBeenCalledWith(
      'site-9',
      expect.any(Array),
      { claimToken: 'fs_claim_old' },
      MERGE,
    );
    expect(res.siteId).toBe('site-9');
    expect(res.claimToken).toBe('fs_claim_old');
    expect(res.liveUrl).toBe('https://notes-alice.flowershow.me');
    expect(
      (deps.siteUrl as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0],
    ).toBeGreaterThan(
      (deps.sync as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0] ??
        Number.POSITIVE_INFINITY,
    );
  });

  it('requires a claim token to update an anonymous site', async () => {
    await expect(
      publish({ files: [html], siteId: 'site-9' }, { kind: 'anon' }, deps),
    ).rejects.toThrow(/claimToken/);
    expect(deps.sync).not.toHaveBeenCalled();
  });

  it.each([
    [403, /not valid for this site/],
    [409, /added to a Flowershow account/],
    [410, /expired/],
    [429, /try again later/],
  ])('maps API status %i to a clear error', async (status, msg) => {
    deps = makeDeps({
      sync: vi.fn().mockRejectedValue(new ApiError(status, 'x', 'raw')),
    });
    await expect(
      publish(
        { files: [html], siteId: 'site-9', claimToken: 'fs_claim_old' },
        { kind: 'anon' },
        deps,
      ),
    ).rejects.toThrow(msg);
  });

  it('does not tell the model to retry with a rejected claim token', async () => {
    deps = makeDeps({
      sync: vi
        .fn()
        .mockRejectedValue(new ApiError(401, 'x', 'Invalid claim token')),
    });
    const err = await publish(
      { files: [html], siteId: 'site-9', claimToken: 'fs_claim_bogus' },
      { kind: 'anon' },
      deps,
    ).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toMatch(/site was created/);
    expect((err as Error).message).not.toContain('fs_claim_bogus');
  });

  it('does not retry when site creation is rate limited', async () => {
    deps = makeDeps({
      createAnonSite: vi
        .fn()
        .mockRejectedValue(new ApiError(429, 'rate_limited', 'raw')),
    });
    await expect(
      publish({ files: [html] }, { kind: 'anon' }, deps),
    ).rejects.toThrow(/try again later/);
    expect(deps.createAnonSite).toHaveBeenCalledTimes(1);
  });

  it('passes a 503 (anonymous publishing disabled) message through', async () => {
    deps = makeDeps({
      createAnonSite: vi
        .fn()
        .mockRejectedValue(
          new ApiError(503, 'anon_disabled', 'temporarily unavailable'),
        ),
    });
    await expect(
      publish({ files: [html] }, { kind: 'anon' }, deps),
    ).rejects.toThrow(/temporarily unavailable/);
  });

  it('returns the URL with a note when processing is still running at the deadline', async () => {
    deps = makeDeps({
      status: vi.fn().mockResolvedValue({ status: 'pending' }),
    });
    let t = 0;
    deps.sleep = vi.fn().mockImplementation(async (ms: number) => {
      t += ms;
    });
    const res = await publish({ files: [html] }, { kind: 'anon' }, deps, {
      pollIntervalMs: 1000,
      pollDeadlineMs: 3000,
      now: () => t,
    });
    expect(deps.status).toHaveBeenCalledTimes(4); // t = 0, 1, 2, 3 s
    expect(res.liveUrl).toBe(ANON.liveUrl);
    expect(res.message).toMatch(/still processing/i);
  });

  it('reports files that failed to process', async () => {
    deps = makeDeps({
      status: vi.fn().mockResolvedValue({
        status: 'error',
        blobs: [
          { path: 'index.md', status: 'error', error: 'bad frontmatter' },
        ],
      }),
    });
    const res = await publish({ files: [html] }, { kind: 'anon' }, deps);
    expect(res.message).toContain('index.md: bad frontmatter');
  });

  it.each(['complete', 'error', 'pending'])(
    'names files that another publish overtook (%s)',
    async (status) => {
      deps = makeDeps({
        status: vi.fn().mockResolvedValue({
          status,
          blobs: [
            { path: 'a.md', status: 'canceled', error: null },
            { path: 'b.md', status: 'success', error: null },
            ...(status === 'error'
              ? [{ path: 'c.md', status: 'error', error: 'bad' }]
              : []),
          ],
        }),
      });
      const res = await publish({ files: [html] }, { kind: 'anon' }, deps, {
        pollDeadlineMs: 0,
      });
      if (status === 'error') expect(res.message).toContain('c.md: bad');
      expect(res.message).toMatch(
        /Not confirmed, .*another publish.*: a\.md$/m,
      );
      expect(res.message).not.toContain('b.md');
    },
  );

  it("doesn't report another publish when nothing changed", async () => {
    deps = makeDeps({
      sync: vi.fn().mockResolvedValue({
        toUpload: [],
        toUpdate: [],
        deleted: [],
        unchanged: ['index.html'],
        summary: { toUpload: 0, toUpdate: 0, deleted: 0, unchanged: 1 },
      }),
      status: vi.fn().mockResolvedValue({
        status: 'error',
        blobs: [{ path: 'other.md', status: 'error', error: 'bad' }],
      }),
    });
    const res = await publish(
      { files: [html], siteId: 'site-u' },
      { kind: 'user', userId: 'u1' },
      deps,
    );
    expect(deps.status).not.toHaveBeenCalled();
    expect(res.message).not.toMatch(/other\.md|still processing/);
  });
});

describe('publish (PDF only)', () => {
  const pdf = { path: 'docs/My Report.pdf', contentBase64: 'JVBERg==' };

  it('points a new site at the PDF page, which has no home page to fall back on', async () => {
    const res = await publish({ files: [pdf] }, { kind: 'anon' }, deps);
    expect(res.liveUrl).toBe(`${ANON.liveUrl}/docs/My+Report`);
    expect(res.message).toContain(`${ANON.liveUrl}/docs/My+Report`);
  });

  it('keeps the root URL when a Markdown page is published too', async () => {
    const res = await publish(
      { files: [pdf, { path: 'index.md', content: '# Hi' }] },
      { kind: 'anon' },
      deps,
    );
    expect(res.liveUrl).toBe(ANON.liveUrl);
  });
});

describe('publish (input validation, before any API call)', () => {
  it.each([
    '../x.md',
    '/abs.md',
    'a/../../b.md',
    'a\\..\\b.md',
    'a\0b.md',
    '',
    './index.html',
    'a/./b.md',
    '.env',
    '.git/config',
    'a\nb.md',
    `${'x'.repeat(600)}/${'y'.repeat(600)}.md`,
  ])('rejects path %j', async (path) => {
    await expect(
      publish({ files: [{ path, content: 'x' }] }, { kind: 'anon' }, deps),
    ).rejects.toThrow(PublishError);
    expect(deps.createAnonSite).not.toHaveBeenCalled();
  });

  it('rejects duplicate paths', async () => {
    await expect(
      publish({ files: [html, html] }, { kind: 'anon' }, deps),
    ).rejects.toThrow(/duplicate/i);
  });

  it('requires exactly one of content and contentBase64', async () => {
    await expect(
      publish({ files: [{ path: 'a.md' }] }, { kind: 'anon' }, deps),
    ).rejects.toThrow(PublishError);
    await expect(
      publish(
        { files: [{ path: 'a.md', content: 'x', contentBase64: 'eA==' }] },
        { kind: 'anon' },
        deps,
      ),
    ).rejects.toThrow(PublishError);
  });

  it('rejects too many files, pointing at the CLI', async () => {
    const files = Array.from({ length: MAX_FILES + 1 }, (_, i) => ({
      path: `p${i}.md`,
      content: 'x',
    }));
    await expect(publish({ files }, { kind: 'anon' }, deps)).rejects.toThrow(
      /fl/,
    );
    expect(deps.createAnonSite).not.toHaveBeenCalled();
  });

  it('rejects content over the total size limit', async () => {
    const big = 'x'.repeat(MAX_TOTAL_BYTES + 1);
    await expect(
      publish(
        { files: [{ path: 'a.md', content: big }] },
        { kind: 'anon' },
        deps,
      ),
    ).rejects.toThrow(/MB/);
  });

  it('rejects an empty file list', async () => {
    await expect(
      publish({ files: [] }, { kind: 'anon' }, deps),
    ).rejects.toThrow(PublishError);
  });
});

describe('publish (base64)', () => {
  it('accepts a data: URI and whitespace in base64', async () => {
    const png = Buffer.from([137, 80, 78, 71]);
    await publish(
      {
        files: [
          {
            path: 'a.png',
            contentBase64: `data:image/png;base64,${png.toString('base64').slice(0, 4)}\n${png.toString('base64').slice(4)}`,
          },
        ],
      },
      { kind: 'anon' },
      deps,
    );
    expect(deps.sync).toHaveBeenCalledWith(
      'site-1',
      [{ path: 'a.png', size: 4, sha: gitBlobSha(png) }],
      { claimToken: 'fs_claim_new' },
      MERGE,
    );
  });

  it('rejects invalid base64 instead of publishing garbage', async () => {
    await expect(
      publish(
        { files: [{ path: 'a.png', contentBase64: 'not base64!!' }] },
        { kind: 'anon' },
        deps,
      ),
    ).rejects.toThrow(/base64/);
  });
});

describe('publish (failures after the site was created)', () => {
  it('includes the claim link and update details when a later step fails', async () => {
    deps = makeDeps({
      upload: vi
        .fn()
        .mockRejectedValue(new ApiError(403, 'upload_failed', 'x')),
    });
    const err = await publish({ files: [html] }, { kind: 'anon' }, deps).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(PublishError);
    expect(err.message).toMatch(/upload/i);
    expect(err.message).toContain(ANON.claimUrl);
    expect(err.message).toContain('site-1');
    expect(err.message).toContain('fs_claim_new');
  });

  it('treats a status error after a successful upload as still processing', async () => {
    deps = makeDeps({
      status: vi.fn().mockRejectedValue(new ApiError(500, 'x', 'boom')),
    });
    const res = await publish({ files: [html] }, { kind: 'anon' }, deps, {
      pollDeadlineMs: 0,
    });
    expect(res.claimUrl).toBe(ANON.claimUrl);
    expect(res.message).toMatch(/still processing/i);
  });

  it('stops polling at the deadline', async () => {
    let t = 0;
    deps = makeDeps({
      status: vi.fn().mockResolvedValue({ status: 'pending' }),
      sleep: vi.fn().mockImplementation(async (ms: number) => {
        t += ms;
      }),
    });
    const res = await publish({ files: [html] }, { kind: 'anon' }, deps, {
      pollIntervalMs: 2000,
      pollDeadlineMs: 10_000,
      now: () => t,
    });
    expect(t).toBeLessThanOrEqual(10_000);
    expect(res.message).toMatch(/still processing/i);
  });

  it('uploads several files concurrently (bounded)', async () => {
    let inFlight = 0;
    let peak = 0;
    deps = makeDeps({
      upload: vi.fn().mockImplementation(async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
      }),
    });
    const files = Array.from({ length: 20 }, (_, i) => ({
      path: `p${i}.md`,
      content: 'x',
    }));
    await publish({ files }, { kind: 'anon' }, deps);
    expect(deps.upload).toHaveBeenCalledTimes(20);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });
});

const USER = { kind: 'user' as const, userId: 'u1' };

describe('publish (signed in)', () => {
  it('passes a lapsed editor premium_required message through and does not suggest a new site', async () => {
    const d = makeDeps({
      sync: vi
        .fn()
        .mockRejectedValue(
          new ApiError(
            403,
            'premium_required',
            'Premium has lapsed on this site',
          ),
        ),
    });
    await expect(
      publish({ files: [html], siteId: 'site-u' }, USER, d),
    ).rejects.toMatchObject({ message: 'Premium has lapsed on this site' });
    expect(d.createUserSite).not.toHaveBeenCalled();
  });

  it('asks the model to check with the user when the site syncs from GitHub', async () => {
    const d = makeDeps({
      sync: vi.fn().mockRejectedValue(
        new ApiError(409, 'github_sync_conflict', 'server text', {
          repository: 'alice/notes',
        }),
      ),
    });
    const err = await publish(
      { files: [html], siteId: 'site-u' },
      USER,
      d,
    ).catch((e) => e);
    expect(err).toBeInstanceOf(PublishError);
    expect(err.message).toMatch(/Nothing was published/);
    expect(err.message).toMatch(/syncs from GitHub \(alice\/notes\)/);
    expect(err.message).toMatch(/ask whether to publish anyway/);
    expect(err.message).toMatch(/overwriteGithubSync: true/);
    expect(d.upload).not.toHaveBeenCalled();
  });

  it('sends the GitHub sync opt-in only when overwriteGithubSync is set', async () => {
    await publish(
      { files: [html], siteId: 'site-u', overwriteGithubSync: true },
      USER,
      deps,
    );
    expect(deps.sync).toHaveBeenCalledWith(
      'site-u',
      expect.any(Array),
      { userId: 'u1' },
      { ...MERGE, overwriteGithubSync: true },
    );
  });

  it('publishes to the given site as the user, with no claim link', async () => {
    const res = await publish({ files: [html], siteId: 'site-u' }, USER, deps);
    expect(deps.createAnonSite).not.toHaveBeenCalled();
    expect(deps.createUserSite).not.toHaveBeenCalled();
    expect(deps.sync).toHaveBeenCalledWith(
      'site-u',
      expect.any(Array),
      { userId: 'u1' },
      MERGE,
    );
    expect(deps.status).toHaveBeenCalledWith(
      'site-u',
      { userId: 'u1' },
      'pub-1',
    );
    expect(res.liveUrl).toBe('https://notes-alice.flowershow.me');
    expect(res.claimUrl).toBeUndefined();
    expect(res.message).toMatch(/siteId site-u/);
  });

  it.each([403, 404])(
    'answers %s the same way: not in your account (no existence leak)',
    async (code) => {
      deps = makeDeps({
        sync: vi.fn().mockRejectedValue(new ApiError(code, 'x', 'x')),
      });
      await expect(
        publish({ files: [html], siteId: 'other' }, USER, deps),
      ).rejects.toThrow(/not found among the sites you can edit.*list-sites/);
    },
  );

  it('passes the server message through for a user-mode 429', async () => {
    deps = makeDeps({
      createUserSite: vi
        .fn()
        .mockRejectedValue(
          new ApiError(429, 'site_limit', 'You have reached the site limit'),
        ),
    });
    await expect(publish({ files: [html] }, USER, deps)).rejects.toThrow(
      /reached the site limit/,
    );
  });

  it('passes the server storage message through for a user-mode 413', async () => {
    deps = makeDeps({
      sync: vi
        .fn()
        .mockRejectedValue(
          new ApiError(413, 'storage_limit_exceeded', 'over the 200 MB limit'),
        ),
    });
    await expect(
      publish({ files: [html], siteId: 'site-u' }, USER, deps),
    ).rejects.toThrow(/over the 200 MB limit/);
  });

  it('points to claim-site for an anonymous site given with its claimToken', async () => {
    deps = makeDeps({
      sync: vi.fn().mockRejectedValue(new ApiError(403, 'forbidden', 'x')),
    });
    await expect(
      publish(
        { files: [html], siteId: 'anon-site', claimToken: 'fs_claim_x' },
        USER,
        deps,
      ),
    ).rejects.toThrow(/claim-site/);
  });

  it('creates a new account site when no siteId is given, named after the first heading', async () => {
    const res = await publish(
      { files: [{ path: 'index.md', content: '# My Notes\n\nhello' }] },
      USER,
      deps,
    );
    expect(deps.createUserSite).toHaveBeenCalledWith('u1', 'My Notes');
    expect(deps.sync).toHaveBeenCalledWith(
      'site-new',
      expect.any(Array),
      { userId: 'u1' },
      MERGE,
    );
    expect(res).toMatchObject({
      siteId: 'site-new',
      liveUrl: 'https://my-notes-alice.flowershow.me',
    });
    expect(res.claimUrl).toBeUndefined();
  });

  it('uses the given name', async () => {
    await publish({ files: [html], name: 'Launch page' }, USER, deps);
    expect(deps.createUserSite).toHaveBeenCalledWith('u1', 'Launch page');
  });

  it('rejects an invalid name before creating anything', async () => {
    await expect(
      publish({ files: [html], name: 'a/b' }, USER, deps),
    ).rejects.toThrow(/Invalid site name/);
    expect(deps.createUserSite).not.toHaveBeenCalled();
  });

  it('gives the new siteId to retry with if the upload fails after creating', async () => {
    deps = makeDeps({
      upload: vi.fn().mockRejectedValue(new Error('boom')),
    });
    await expect(publish({ files: [html] }, USER, deps)).rejects.toThrow(
      /siteId "site-new"/,
    );
  });
});

describe('siteNameFor', () => {
  const enc = (path: string, text: string) => ({
    path,
    bytes: new TextEncoder().encode(text),
  });
  it.each([
    [[enc('index.md', '---\ntitle: "From FM"\n---\n# Heading')], 'From FM'],
    [[enc('index.md', 'intro\n\n## Sub\n# **Bold** title #')], 'Bold title'],
    [
      [enc('index.html', '<title>Page &amp; co</title><h1>x</h1>')],
      'Page &amp; co',
    ],
    [
      [enc('index.html', '<h1 class="x">Hello <em>there</em></h1>')],
      'Hello there',
    ],
    [[enc('about.md', '# About'), enc('index.md', '# Home')], 'Home'],
    [[enc('style.css', 'body{}')], 'site-abc123'],
    [[enc('index.md', '# ///')], 'site-abc123'],
  ])('%#', (files, expected) => {
    expect(siteNameFor(undefined, files, () => 'abc123')).toBe(expected);
  });
});

describe('publish (partial updates)', () => {
  const withDeleted = (deleted: string[], excluded?: string[]) =>
    makeDeps({
      sync: vi.fn().mockImplementation(async (_siteId, files) => ({
        toUpload: files.map((f: { path: string }) => ({
          path: f.path,
          uploadUrl: `https://upload/${f.path}`,
          contentType: 'text/markdown',
        })),
        toUpdate: [],
        deleted,
        excluded,
        unchanged: [],
        summary: {
          toUpload: files.length,
          toUpdate: 0,
          deleted: deleted.length,
          unchanged: 0,
        },
        publishId: 'pub-1',
      })),
    });
  const page = { path: 'about.md', content: '# About' };

  it.each([
    ['anonymous', { kind: 'anon' as const }, { claimToken: 'fs_claim_old' }],
    ['signed in', USER, { userId: 'u1' }],
  ])(
    'sends only the given files in merge mode by default (%s)',
    async (_label, mode, credential) => {
      const res = await publish(
        { files: [page], siteId: 'site-9', claimToken: 'fs_claim_old' },
        mode,
        deps,
      );
      expect(deps.sync).toHaveBeenCalledWith(
        'site-9',
        [expect.objectContaining({ path: 'about.md' })],
        credential,
        { mode: 'merge', delete: [] },
      );
      expect(res.message).toMatch(/other files are kept/);
      expect(res.message).toMatch(/delete/);
    },
  );

  it.each([
    ['anonymous', { kind: 'anon' as const }, { claimToken: 'fs_claim_old' }],
    ['signed in', USER, { userId: 'u1' }],
  ])(
    'deletes the listed paths, with no files needed (%s)',
    async (_label, mode, credential) => {
      deps = withDeleted(['old.md']);
      const res = await publish(
        {
          files: [],
          delete: ['old.md', 'missing.md'],
          siteId: 'site-9',
          claimToken: 'fs_claim_old',
        },
        mode,
        deps,
      );
      expect(deps.sync).toHaveBeenCalledWith('site-9', [], credential, {
        mode: 'merge',
        delete: ['old.md', 'missing.md'],
      });
      expect(deps.upload).not.toHaveBeenCalled();
      expect(res.message).toContain('Deleted: old.md');
      expect(res.message).toMatch(
        /Not deleted, because no such file was found on the site \(.*may still be processing.*\): missing\.md/,
      );
    },
  );

  it('reports deletes that failed separately from missing files', async () => {
    deps = makeDeps({
      sync: vi.fn().mockResolvedValue({
        toUpload: [],
        toUpdate: [],
        deleted: [],
        deleteFailed: ['stuck.md'],
        unchanged: [],
        summary: { toUpload: 0, toUpdate: 0, deleted: 0, unchanged: 0 },
      }),
    });
    const res = await publish(
      { files: [], delete: ['stuck.md', 'missing.md'], siteId: 'site-u' },
      USER,
      deps,
    );
    expect(res.message).toContain(
      'Could not delete (please try again): stuck.md',
    );
    expect(res.message).toMatch(/no such file was found.*: missing\.md$/m);
  });

  describe('replaceWholeSite', () => {
    const DRY = { mode: 'replace', delete: [], dryRun: true };
    const REPLACE = { mode: 'replace', delete: [] };

    it.each([
      ['anonymous', { kind: 'anon' as const }, { claimToken: 'fs_claim_old' }],
      ['signed in', USER, { userId: 'u1' }],
    ])(
      'refuses to remove files without confirmDeleteCount, listing them (%s)',
      async (_label, mode, credential) => {
        deps = withDeleted(['a.md', 'b.md']);
        await expect(
          publish(
            {
              files: [page],
              replaceWholeSite: true,
              siteId: 'site-9',
              claimToken: 'fs_claim_old',
            },
            mode,
            deps,
          ),
        ).rejects.toThrow(
          /Nothing was published.*remove 2 file\(s\).*: a\.md, b\.md\.[\s\S]*Ask the user first[\s\S]*confirmDeleteCount: 2/,
        );
        expect(deps.sync).toHaveBeenCalledTimes(1);
        expect(deps.sync).toHaveBeenCalledWith(
          'site-9',
          expect.any(Array),
          credential,
          DRY,
        );
        expect(deps.upload).not.toHaveBeenCalled();
      },
    );

    it('replaces the site once the count is confirmed', async () => {
      deps = withDeleted(['a.md', 'b.md']);
      const res = await publish(
        {
          files: [page],
          replaceWholeSite: true,
          confirmDeleteCount: 2,
          siteId: 'site-u',
        },
        USER,
        deps,
      );
      expect(deps.sync).toHaveBeenCalledTimes(2);
      expect(deps.sync).toHaveBeenNthCalledWith(
        1,
        'site-u',
        expect.any(Array),
        { userId: 'u1' },
        DRY,
      );
      expect(deps.sync).toHaveBeenNthCalledWith(
        2,
        'site-u',
        expect.any(Array),
        { userId: 'u1' },
        REPLACE,
      );
      expect(res.message).toMatch(/removed 2 file\(s\)/);
    });

    it('says which files the site settings leave out', async () => {
      deps = withDeleted([], ['drafts/a.md']);
      const res = await publish(
        { files: [page], siteId: 'site-u' },
        USER,
        deps,
      );
      expect(res.message).toMatch(/Not published, .*settings.*drafts\/a\.md/);
    });

    it('refuses when the confirmed count no longer matches', async () => {
      deps = withDeleted(['a.md', 'b.md', 'c.md']);
      await expect(
        publish(
          {
            files: [page],
            replaceWholeSite: true,
            confirmDeleteCount: 2,
            siteId: 'site-u',
          },
          USER,
          deps,
        ),
      ).rejects.toThrow(
        /confirmDeleteCount was 2.*remove 3|remove 3.*confirmDeleteCount was 2/,
      );
      expect(deps.sync).toHaveBeenCalledTimes(1);
    });

    it('lists only the first 20 paths', async () => {
      deps = withDeleted(Array.from({ length: 25 }, (_, i) => `p${i}.md`));
      const err = await publish(
        { files: [page], replaceWholeSite: true, siteId: 'site-u' },
        USER,
        deps,
      ).catch((e: Error) => e);
      expect((err as Error).message).toMatch(/p19\.md and 5 more\./);
      expect((err as Error).message).not.toContain('p20.md');
    });

    it('goes ahead without confirmation when nothing would be removed', async () => {
      deps = withDeleted([]);
      await publish(
        { files: [page], replaceWholeSite: true, siteId: 'site-u' },
        USER,
        deps,
      );
      expect(deps.sync).toHaveBeenCalledTimes(2);
      expect(deps.sync).toHaveBeenLastCalledWith(
        'site-u',
        expect.any(Array),
        { userId: 'u1' },
        REPLACE,
      );
    });

    it('skips the dry run for a site created by this call', async () => {
      await publish({ files: [html], replaceWholeSite: true }, USER, deps);
      expect(deps.sync).toHaveBeenCalledTimes(1);
      expect(deps.sync).toHaveBeenCalledWith(
        'site-new',
        expect.any(Array),
        { userId: 'u1' },
        REPLACE,
      );
    });
  });

  it('normalises and de-duplicates delete paths', async () => {
    await publish(
      {
        files: [],
        delete: ['docs\\old.md', 'docs/old.md'],
        siteId: 'site-u',
      },
      USER,
      deps,
    );
    expect(deps.sync).toHaveBeenCalledWith(
      'site-u',
      [],
      { userId: 'u1' },
      {
        mode: 'merge',
        delete: ['docs/old.md'],
      },
    );
  });

  it.each([
    [
      'delete without siteId',
      { files: [html], delete: ['a.md'] },
      /existing site/,
    ],
    [
      'delete with replaceWholeSite',
      {
        files: [html],
        delete: ['a.md'],
        replaceWholeSite: true,
        siteId: 'site-u',
      },
      /either delete or replaceWholeSite/,
    ],
    [
      'a path in both files and delete',
      { files: [html], delete: ['index.html'], siteId: 'site-u' },
      /both files and delete/,
    ],
    [
      'an invalid delete path',
      { files: [], delete: ['../x'], siteId: 'site-u' },
      /Invalid path to delete/,
    ],
    [
      'replaceWholeSite with no files (would empty the site)',
      { files: [], replaceWholeSite: true, siteId: 'site-u' },
      /No files to publish/,
    ],
    [
      'confirmDeleteCount without replaceWholeSite',
      { files: [html], confirmDeleteCount: 3, siteId: 'site-u' },
      /only applies with replaceWholeSite/,
    ],
  ])('rejects %s before any API call', async (_label, input, message) => {
    await expect(publish(input, USER, deps)).rejects.toThrow(message);
    expect(deps.sync).not.toHaveBeenCalled();
    expect(deps.createUserSite).not.toHaveBeenCalled();
  });
});
