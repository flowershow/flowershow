import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {} }));

const { computeFilesToUpsert, computeFilesToDelete } = await import(
  '../../src/github-sync-workflow.js'
);
const {
  GitHubRateLimitError,
  InvalidSiteConfigError,
  fetchGitHubConfig,
  fetchGitHubFileStream,
} = await import('../../src/github.js');

function makeTree(items) {
  return { tree: items };
}

function makeItem(path, sha = 'abc123', type = 'blob', size = 1) {
  return { path, sha, type, size };
}

describe('computeFilesToUpsert', () => {
  it('marks new file as added', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('notes/page.md', 'sha1')]),
      'notes/',
      [],
      [],
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      filePath: 'page.md',
      changeType: 'added',
    });
  });

  it('marks file with changed SHA as updated', () => {
    const result = computeFilesToUpsert(
      [{ path: 'page.md', sha: 'old' }],
      makeTree([makeItem('notes/page.md', 'new')]),
      'notes/',
      [],
      [],
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      filePath: 'page.md',
      changeType: 'updated',
    });
  });

  it('excludes file with unchanged SHA', () => {
    const result = computeFilesToUpsert(
      [{ path: 'page.md', sha: 'same' }],
      makeTree([makeItem('notes/page.md', 'same')]),
      'notes/',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });

  it('skips directory tree items', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([{ path: 'notes', sha: 'abc', type: 'tree' }]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });

  it('skips files outside rootDir', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('other/page.md', 'sha1')]),
      'notes/',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });

  it('strips rootDir prefix from filePath', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('content/docs/page.md', 'sha1')]),
      'content/',
      [],
      [],
    );
    expect(result[0].filePath).toBe('docs/page.md');
  });

  it('includes all files when rootDir is empty', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('a.md', 'sha1'), makeItem('b/c.md', 'sha2')]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(2);
  });

  it('excludes files matching excludes', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([
        makeItem('private/secret.md', 'sha1'),
        makeItem('public/page.md', 'sha2'),
      ]),
      '',
      [],
      ['private'],
    );
    expect(result).toHaveLength(1);
    expect(result[0].filePath).toBe('public/page.md');
  });

  it('excludes files matching excludes when a rootDir is set (#1331)', () => {
    // Exclude patterns are site-relative ("/notes"); the GitHub tree paths carry
    // the rootDir prefix ("site/notes/..."). The exclude must still match after
    // the prefix is stripped.
    const result = computeFilesToUpsert(
      [],
      makeTree([
        makeItem('site/notes/private.md', 'sha1'),
        makeItem('site/docs/page.md', 'sha2'),
      ]),
      'site/',
      [],
      ['/notes'],
    );
    expect(result.map((r) => r.filePath)).toEqual(['docs/page.md']);
  });

  it('applies includes relative to rootDir (#1331)', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([
        makeItem('site/docs/page.md', 'sha1'),
        makeItem('site/notes/page.md', 'sha2'),
      ]),
      'site/',
      ['/docs'],
      [],
    );
    expect(result.map((r) => r.filePath)).toEqual(['docs/page.md']);
  });

  it('includes only files matching includes when includes is non-empty', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([
        makeItem('docs/page.md', 'sha1'),
        makeItem('other/page.md', 'sha2'),
      ]),
      '',
      ['docs'],
      [],
    );
    expect(result).toHaveLength(1);
    expect(result[0].filePath).toBe('docs/page.md');
  });

  it('excludes takes precedence over includes', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('docs/secret.md', 'sha1')]),
      '',
      ['docs'],
      ['docs/secret.md'],
    );
    expect(result).toHaveLength(0);
  });

  it('always includes config.json regardless of includes filter', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('config.json', 'sha1'), makeItem('page.md', 'sha2')]),
      '',
      ['docs'],
      [],
    );
    expect(result).toHaveLength(1);
    expect(result[0].filePath).toBe('config.json');
  });

  it('always includes custom.css regardless of includes filter', () => {
    const result = computeFilesToUpsert(
      [],
      makeTree([makeItem('custom.css', 'sha1'), makeItem('page.md', 'sha2')]),
      '',
      ['docs'],
      [],
    );
    expect(result).toHaveLength(1);
    expect(result[0].filePath).toBe('custom.css');
  });

  it('returns empty array for empty tree', () => {
    const result = computeFilesToUpsert(
      [{ path: 'page.md', sha: 'sha1' }],
      makeTree([]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });
});

describe('computeFilesToDelete', () => {
  it('returns blob no longer in the tree', () => {
    const result = computeFilesToDelete(
      [{ path: 'old.md' }],
      makeTree([makeItem('new.md', 'sha1')]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(1);
    expect(result[0].path).toBe('old.md');
  });

  it('does not return blob still present in the tree', () => {
    const result = computeFilesToDelete(
      [{ path: 'page.md' }],
      makeTree([makeItem('page.md', 'sha1')]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });

  it('returns blob excluded from visible paths', () => {
    const result = computeFilesToDelete(
      [{ path: 'private/secret.md' }],
      makeTree([makeItem('private/secret.md', 'sha1')]),
      '',
      [],
      ['private'],
    );
    expect(result).toHaveLength(1);
  });

  it('returns empty array when existingBlobs is empty', () => {
    const result = computeFilesToDelete(
      [],
      makeTree([makeItem('page.md', 'sha1')]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });

  it('returns all blobs when tree is empty', () => {
    const result = computeFilesToDelete(
      [{ path: 'a.md' }, { path: 'b.md' }],
      makeTree([]),
      '',
      [],
      [],
    );
    expect(result).toHaveLength(2);
  });

  it('strips rootDir when computing visible paths', () => {
    const result = computeFilesToDelete(
      [{ path: 'page.md' }],
      makeTree([makeItem('content/page.md', 'sha1')]),
      'content/',
      [],
      [],
    );
    expect(result).toHaveLength(0);
  });

  it('deletes now-excluded blobs when a rootDir is set (#1331)', () => {
    // A previously-synced blob whose path is now covered by contentExclude must
    // be marked for deletion even though the tree path carries the rootDir prefix.
    const result = computeFilesToDelete(
      [{ path: 'notes/private.md' }, { path: 'docs/page.md' }],
      makeTree([
        makeItem('site/notes/private.md', 'sha1'),
        makeItem('site/docs/page.md', 'sha2'),
      ]),
      'site/',
      [],
      ['/notes'],
    );
    expect(result.map((b) => b.path)).toEqual(['notes/private.md']);
  });
});

/** In-memory R2 bucket with the methods storage.js uses. */
function createFakeBucket(keys = []) {
  const objects = new Map(keys.map((key) => [key, new Uint8Array()]));
  return {
    objects,
    async put(key, value) {
      objects.set(key, new Uint8Array(await new Response(value).arrayBuffer()));
    },
    async get(key) {
      const bytes = objects.get(key);
      return bytes && { size: bytes.length, arrayBuffer: async () => bytes };
    },
    async delete(keys) {
      for (const key of [keys].flat()) objects.delete(key);
    },
    async list({ prefix }) {
      const matching = [...objects.keys()].filter((k) => k.startsWith(prefix));
      return { objects: matching.map((key) => ({ key })), truncated: false };
    },
  };
}

/**
 * Run the workflow against a fake bucket and GitHub. The site has `blobs`;
 * steps fail like Cloudflare's when their output is over 1 MiB. `beforeDownload`
 * runs before each GitHub file download and can throw. `resetAtStep` makes the
 * runtime throw into run() once when that step starts, as a code update does;
 * run() then runs again and finished steps return their stored output.
 * `settings` is the config saved in the dashboard.
 * `fetchConfig` replaces the config.json read.
 * `finalizerExists` makes creating the finalizer fail as a duplicate.
 */
async function runSync({
  tree,
  blobs = [],
  bucketKeys = [],
  beforeDownload,
  resetAtStep,
  finalizerExists = false,
  fetchConfig = async () => ({}),
  rootDir = '',
  settings = {},
}) {
  vi.resetModules();
  const bucket = createFakeBucket(bucketKeys);
  const queries = [];
  const downloads = [];
  vi.doMock('../../src/utils.js', () => ({
    captureError: vi.fn(),
    generateId: () => 'id',
  }));
  vi.doMock('../../src/github.js', () => ({
    GitHubRateLimitError,
    getGitHubInstallationToken: async () => 'token',
    InvalidSiteConfigError,
    fetchGitHubConfig: fetchConfig,
    fetchGitHubRepoTree: async () => tree,
    fetchGitHubFileStream: async (_repo, sha) => {
      downloads.push(sha);
      if (beforeDownload) await beforeDownload(sha);
      const { size } = tree.tree.find((item) => item.sha === sha);
      return new Blob([new Uint8Array(size)]).stream();
    },
  }));
  const sql = async (strings, ...values) => {
    const text = strings.join('?');
    queries.push({ text, values });
    if (text.includes('FROM "Site"')) {
      return [{ id: 'site1', config_json: settings }];
    }
    if (text.includes('FROM "Blob"')) return blobs;
    return [];
  };
  vi.doMock('../../src/clients.js', () => ({
    getPostgresClient: () => sql,
    getStorageClient: () => ({ type: 'r2', client: bucket }),
  }));

  const { GitHubSyncWorkflow } = await import(
    '../../src/github-sync-workflow.js'
  );
  const workflow = new GitHubSyncWorkflow();
  workflow.env = {
    PUBLISH_FINALIZER_WORKFLOW: {
      create: vi.fn(async () => {
        if (finalizerExists) throw new Error('instance.already_exists');
      }),
      get: async () => ({ id: 'pub1' }),
    },
  };
  const stored = new Map();
  let resetPending = resetAtStep;
  const step = {
    do: async (name, fn) => {
      if (stored.has(name)) return stored.get(name);
      if (name === resetPending) {
        resetPending = undefined;
        throw new Error('Durable Object reset because its code was updated.');
      }
      const output = await fn();
      const bytes = JSON.stringify(output ?? null).length;
      if (bytes > 1024 * 1024) throw new Error(`${name} output ${bytes} B`);
      stored.set(name, output);
      return output;
    },
    sleep: vi.fn(),
  };
  const event = {
    instanceId: 'pub1-github',
    payload: {
      publishId: 'pub1',
      siteId: 'site1',
      ghRepository: 'org/repo',
      ghBranch: 'design-system-site',
      rootDir,
      githubInstallationId: '1',
    },
  };
  const run = workflow.run(event, step).catch((err) => {
    if (!err.message.startsWith('Durable Object reset')) throw err;
    return workflow.run(event, step);
  });
  return {
    run,
    bucket,
    queries,
    downloads,
    sleep: step.sleep,
    finalizer: workflow.env.PUBLISH_FINALIZER_WORKFLOW.create,
  };
}

const planKeys = (bucket) =>
  [...bucket.objects.keys()].filter((key) => key.includes('/_github-sync/'));

describe('GitHubSyncWorkflow', () => {
  it('writes and deletes under the "main" storage prefix, not the git branch', async () => {
    const { run, bucket } = await runSync({
      tree: makeTree([
        makeItem('page.md', 'sha1', 'blob', 5),
        makeItem('img.png', 'sha2', 'blob', 7),
      ]),
      // old.md is gone from the GitHub tree, so it gets deleted.
      blobs: [{ path: 'old.md', sha: 'x' }],
      bucketKeys: ['site1/main/raw/old.md'],
    });
    await run;

    expect([...bucket.objects.keys()].sort()).toEqual([
      'site1/main/raw/img.png',
      'site1/main/raw/page.md',
    ]);
    expect(bucket.objects.get('site1/main/raw/img.png')).toHaveLength(7);
  });

  // Each step output is capped at 1 MiB. The batches of a sync this size were
  // over it when steps returned them.
  it('syncs 8,000 new files with every step output under 1 MiB', async () => {
    const items = Array.from({ length: 8000 }, (_, i) =>
      makeItem(
        `notes/section-${i % 50}/a-fairly-long-page-name-${i}.md`,
        `s${i}`,
      ),
    );
    const { run, bucket, queries } = await runSync({ tree: makeTree(items) });
    await run;

    const uploaded = [...bucket.objects.keys()];
    expect(uploaded).toHaveLength(8000);
    expect(planKeys(bucket)).toEqual([]);
    const publishFiles = queries.filter((q) =>
      q.text.includes('INSERT INTO "PublishFile"'),
    );
    expect(publishFiles).toHaveLength(8000);
  });

  it('stops before deleting anything when GitHub cuts the file list', async () => {
    const { run, bucket, downloads } = await runSync({
      tree: { ...makeTree([makeItem('page.md', 'sha1')]), truncated: true },
      blobs: [{ path: 'old.md', sha: 'x' }],
      bucketKeys: ['site1/main/raw/old.md'],
    });

    await expect(run).rejects.toThrow(/only part of the file list/);
    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/old.md']);
    expect(downloads).toEqual([]);
  });

  it('leaves out the paths that config.json excludes', async () => {
    const { run, bucket } = await runSync({
      tree: makeTree([
        makeItem('page.md', 's1'),
        makeItem('drafts/a.md', 's2'),
      ]),
      fetchConfig: async () => ({
        contentInclude: null,
        contentExclude: ['/drafts'],
      }),
    });
    await run;

    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/page.md']);
  });

  it('skips the default list, removes what was published and records it', async () => {
    const { run, bucket, queries } = await runSync({
      tree: makeTree([
        makeItem('site/page.md', 's1'),
        makeItem('site/.gitignore', 's2'),
        makeItem('site/node_modules/a/README.md', 's3'),
        makeItem('site/node_modules/b/README.md', 's4'),
        makeItem('site/.env', 's5'),
        makeItem('site/drafts/.env', 's6'),
      ]),
      blobs: [
        { path: 'page.md', sha: 's1' },
        { path: '.gitignore', sha: 's2' },
        { path: '.env', sha: 's5' },
      ],
      bucketKeys: [
        'site1/main/raw/page.md',
        'site1/main/raw/.gitignore',
        'site1/main/raw/.env',
      ],
      fetchConfig: async () => ({ contentExclude: ['/drafts'] }),
      rootDir: 'site',
    });
    await run;

    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/page.md']);
    const recorded = queries.find((q) => q.text.includes("'canceled'"));
    expect(recorded.values).toContain('["node_modules/",".env"]');
  });

  it('publishes build folders, and listed files that contentInclude names', async () => {
    const { run, bucket, queries } = await runSync({
      tree: makeTree([
        makeItem('page.md', 's1'),
        makeItem('.env', 's2'),
        makeItem('build/index.md', 's3'),
      ]),
      fetchConfig: async () => ({ contentInclude: ['/', '/.env'] }),
    });
    await run;

    expect([...bucket.objects.keys()].sort()).toEqual([
      'site1/main/raw/.env',
      'site1/main/raw/build/index.md',
      'site1/main/raw/page.md',
    ]);
    expect(queries.some((q) => q.text.includes("'canceled'"))).toBe(false);
  });

  describe('Content Include / Content Exclude in the site settings', () => {
    const sync = (settings, config = {}) =>
      runSync({
        tree: makeTree([
          makeItem('config.json', 's0'),
          makeItem('page.md', 's1'),
          makeItem('drafts/a.md', 's2'),
        ]),
        blobs: [{ path: 'drafts/a.md', sha: 's2' }],
        bucketKeys: ['site1/main/raw/drafts/a.md'],
        settings,
        fetchConfig: async () => config,
      });
    const published = ({ bucket }) =>
      [...bucket.objects.keys()]
        .map((key) => key.replace('site1/main/raw/', ''))
        .sort();
    const ALL = ['config.json', 'drafts/a.md', 'page.md'];
    const WITHOUT_DRAFTS = ['config.json', 'page.md'];

    it.each([
      ['exclude', { contentExclude: [' drafts/'] }, {}, WITHOUT_DRAFTS],
      ['include', { contentInclude: ['page.md'] }, {}, WITHOUT_DRAFTS],
      [
        'null in config.json',
        { contentExclude: ['/drafts'] },
        { contentExclude: null },
        WITHOUT_DRAFTS,
      ],
      [
        'config.json wins',
        { contentExclude: ['/drafts'] },
        { contentExclude: [] },
        ALL,
      ],
      ['no settings', null, {}, ALL],
      ['malformed', { contentExclude: '/drafts' }, {}, ALL],
      ['blank entries', { contentExclude: ['', ' '] }, {}, ALL],
    ])('%s', async (_name, settings, config, expected) => {
      const result = await sync(settings, config);
      await result.run;
      expect(published(result)).toEqual(expected);
    });

    it.each([[{ contentInclude: ['*.md'] }], [{ contentExclude: ['/'] }]])(
      'stops instead of emptying the site: %j',
      async (settings) => {
        const result = await sync(settings);
        await expect(result.run).rejects.toThrow(/leave out every file/);
        expect(published(result)).toEqual(['drafts/a.md']);
        const row = result.queries.find((q) =>
          q.text.includes('INSERT INTO "PublishFile"'),
        );
        expect(row.values).toContain('Site settings');
      },
    );

    it('stops when only files on the default list are left', async () => {
      const result = await runSync({
        tree: makeTree([
          makeItem('page.md', 's1'),
          makeItem('.gitignore', 's2'),
          makeItem('node_modules/a/README.md', 's3'),
        ]),
        blobs: [{ path: 'page.md', sha: 's1' }],
        bucketKeys: ['site1/main/raw/page.md'],
        settings: { contentExclude: ['/page.md'] },
      });
      await expect(result.run).rejects.toThrow(/leave out every file/);
      expect(published(result)).toEqual(['page.md']);
    });

    it('Content Include brings back a listed file it names', async () => {
      const named = await runSync({
        tree: makeTree([makeItem('page.md', 's1'), makeItem('.env', 's2')]),
        settings: { contentInclude: ['/', '/.env'] },
      });
      await named.run;
      expect(published(named)).toEqual(['.env', 'page.md']);
    });
  });

  it.each([
    ['its only page is in a listed folder', 'site/.claude/skills/a.md'],
    ['its only page moved within one', 'site/.claude/skills/b.md'],
  ])('keeps a site when %s', async (_name, path) => {
    const { run, bucket, queries } = await runSync({
      tree: makeTree([
        makeItem('README.md', 's0'),
        makeItem('site/LICENSE', 's1'),
        makeItem('site/_footer.html', 's2'),
        makeItem('site/404.md', 's4'),
        makeItem(path, 's3'),
      ]),
      blobs: [{ path: '.claude/skills/a.md', sha: 's3' }],
      bucketKeys: ['site1/main/raw/.claude/skills/a.md'],
      rootDir: 'site',
    });

    await expect(run).rejects.toThrow(/only pages left are in/);
    expect([...bucket.objects.keys()]).toEqual([
      'site1/main/raw/.claude/skills/a.md',
    ]);
    expect(queries.some((q) => q.text.includes("'canceled'"))).toBe(false);
  });

  it.each([
    [
      'the owner deletes the last ordinary page',
      ['index.md', '.claude/a.md'],
      {},
    ],
    [
      'contentExclude names the listed folder',
      ['.claude/a.md'],
      { contentExclude: ['/.claude'] },
    ],
  ])('removes the last page when %s', async (_name, paths, config) => {
    const { run, bucket } = await runSync({
      tree: makeTree([
        makeItem('logo.png', 's1'),
        makeItem('.claude/a.md', 's2'),
      ]),
      blobs: paths.map((path) => ({ path, sha: 's2' })),
      bucketKeys: paths.map((path) => `site1/main/raw/${path}`),
      fetchConfig: async () => config,
    });
    await run;

    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/logo.png']);
  });

  it('removes the last page when no listed file is a page', async () => {
    const { run, bucket } = await runSync({
      tree: makeTree([
        makeItem('logo.png', 's1'),
        makeItem('.claude/settings.json', 's2'),
      ]),
      blobs: [{ path: 'old.md', sha: 'x' }],
      bucketKeys: ['site1/main/raw/old.md'],
    });
    await run;

    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/logo.png']);
  });

  it('keeps listed files inside a named folder off the site', async () => {
    const { run, bucket, queries } = await runSync({
      tree: makeTree(
        [
          'page.md',
          '.claude/skills/a.md',
          '.claude/skills/.env',
          '.claude/skills/a/run.log',
          'node_modules/mermaid/dist/mermaid.min.js',
        ].map((path) => makeItem(path, path)),
      ),
      blobs: [{ path: '.claude/skills/.env', sha: 'old' }],
      bucketKeys: ['site1/main/raw/.claude/skills/.env'],
      fetchConfig: async () => ({
        contentInclude: ['/', '/.claude/skills', '/node_modules/mermaid'],
      }),
    });
    await run;

    expect([...bucket.objects.keys()].sort()).toEqual([
      'site1/main/raw/.claude/skills/a.md',
      'site1/main/raw/node_modules/mermaid/dist/mermaid.min.js',
      'site1/main/raw/page.md',
    ]);
    const recorded = queries.find((q) => q.text.includes("'canceled'"));
    expect(recorded.values).toContain(
      '[".claude/skills/.env",".claude/skills/a/run.log"]',
    );
  });

  it('publishes agent files that Content Include in the settings names', async () => {
    const { run, bucket } = await runSync({
      tree: makeTree([
        makeItem('page.md', 's1'),
        makeItem('.claude/skills/a.md', 's2'),
        makeItem('.claude/settings.json', 's3'),
      ]),
      blobs: [{ path: '.claude/settings.json', sha: 's3' }],
      bucketKeys: ['site1/main/raw/.claude/settings.json'],
      settings: { contentInclude: ['/', '/.claude/skills'] },
    });
    await run;

    expect([...bucket.objects.keys()].sort()).toEqual([
      'site1/main/raw/.claude/skills/a.md',
      'site1/main/raw/page.md',
    ]);
  });

  it('reads config.json from the root directory', async () => {
    const fetchConfig = vi.fn(async () => ({}));
    const tree = makeTree([makeItem('site/page.md', 's1')]);
    const { run } = await runSync({ tree, fetchConfig, rootDir: '/site/' });
    await run;

    expect(fetchConfig).toHaveBeenCalledWith(
      'org/repo',
      tree,
      'site/config.json',
      'token',
    );
  });

  it('changes no files when the config.json request fails', async () => {
    const { run, bucket, downloads, finalizer } = await runSync({
      tree: makeTree([makeItem('page.md', 'sha1')]),
      blobs: [{ path: 'old.md', sha: 'x' }],
      bucketKeys: ['site1/main/raw/old.md'],
      fetchConfig: async () => {
        throw new Error('GitHub API 500');
      },
    });

    await expect(run).rejects.toThrow('GitHub API 500');
    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/old.md']);
    expect(downloads).toEqual([]);
    expect(finalizer).not.toHaveBeenCalled();
  });

  it('changes no files and records the reason when config.json is invalid', async () => {
    const { run, bucket, queries, downloads } = await runSync({
      tree: makeTree([makeItem('page.md', 'sha1')]),
      blobs: [{ path: 'old.md', sha: 'x' }],
      bucketKeys: ['site1/main/raw/old.md'],
      fetchConfig: async () => {
        throw new InvalidSiteConfigError('config.json is not valid');
      },
    });

    await expect(run).rejects.toThrow('config.json is not valid');
    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/old.md']);
    expect(downloads).toEqual([]);
    const rows = queries.filter((q) =>
      q.text.includes('INSERT INTO "PublishFile"'),
    );
    expect(rows.map((q) => q.values)).toEqual([
      ['pub1-config', 'pub1', 'config.json', 'config.json is not valid'],
    ]);
    expect(
      queries.some((q) => q.text.includes('UPDATE "Publish" SET completed_at')),
    ).toBe(true);
  });

  it('marks a file over 100 MB as an error without downloading it', async () => {
    const { run, bucket, queries, downloads } = await runSync({
      tree: makeTree([
        makeItem('page.md', 'sha1'),
        makeItem('video.mp4', 'big', 'blob', 100 * 1024 * 1024 + 1),
      ]),
    });
    await run;

    expect(downloads).toEqual(['sha1']);
    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/page.md']);
    const error = queries.find((q) => q.text.includes("SET status = 'error'"));
    expect(error.values).toEqual([
      'File video.mp4 exceeds maximum size of 100MB',
      'pub1',
      'video.mp4',
    ]);
  });

  // GitHub allows about 5,000 API requests per hour, one per file. A sync of
  // 6,001 files lost 1,003 of them to 403 responses.
  it('waits for the rate-limit reset and fetches the refused files again', async () => {
    let refuse = true;
    const { run, bucket, queries, downloads, sleep } = await runSync({
      tree: makeTree([makeItem('a.md', 'sha1'), makeItem('b.md', 'sha2')]),
      beforeDownload: async (sha) => {
        if (sha === 'sha2' && refuse) {
          refuse = false;
          throw new GitHubRateLimitError('limit', Date.now() + 60_000);
        }
      },
    });
    await run;

    expect(downloads).toEqual(['sha1', 'sha2', 'sha2']);
    expect(sleep).toHaveBeenCalledOnce();
    const ms = sleep.mock.calls[0][1];
    expect(ms).toBeGreaterThan(59_000);
    expect(ms).toBeLessThanOrEqual(61_000);
    expect([...bucket.objects.keys()].sort()).toEqual([
      'site1/main/raw/a.md',
      'site1/main/raw/b.md',
    ]);
    expect(queries.some((q) => q.text.includes("SET status = 'error'"))).toBe(
      false,
    );
  });

  // Production, 2026-11-18: a worker deploy reset a 10,501-file sync during
  // batch 519. The catch block deleted the sync plan before the runtime ran
  // the batch again, so the last 101 files were never uploaded.
  it('finishes the sync after a runtime reset in the middle of the uploads', async () => {
    const items = Array.from({ length: 50 }, (_, i) =>
      makeItem(`p${i}.md`, `s${i}`),
    );
    const { run, bucket, queries, finalizer } = await runSync({
      tree: makeTree(items),
      resetAtStep: 'process-files-to-upsert-batch-1',
    });
    await run;

    expect([...bucket.objects.keys()]).toHaveLength(50);
    expect(planKeys(bucket)).toEqual([]);
    expect(queries.some((q) => q.text.includes("SET status = 'error'"))).toBe(
      false,
    );
    expect(finalizer).toHaveBeenCalledOnce();
  });

  it('stops with the same error after a runtime reset while recording it', async () => {
    const { run, bucket } = await runSync({
      tree: makeTree([makeItem('page.md', 'sha1')]),
      fetchConfig: async () => {
        throw new InvalidSiteConfigError('config.json is not valid');
      },
      resetAtStep: 'record-config-error',
    });

    await expect(run).rejects.toThrow('config.json is not valid');
    expect(bucket.objects.size).toBe(0);
  });

  // A reset after create() but before the step result is stored runs
  // start-publish-finalizer again, and the finalizer then exists already.
  it('carries on when the finalizer was already started by an earlier attempt', async () => {
    const { run, bucket } = await runSync({
      tree: makeTree([makeItem('a.md', 'sha1')]),
      finalizerExists: true,
    });
    await run;

    expect([...bucket.objects.keys()]).toEqual(['site1/main/raw/a.md']);
  });

  it('marks a file as an error when the rate limit refuses it after every wait', async () => {
    const { run, bucket, queries, sleep } = await runSync({
      tree: makeTree([makeItem('a.md', 'sha1')]),
      beforeDownload: async () => {
        throw new GitHubRateLimitError('GitHub API 403 Forbidden', 0);
      },
    });
    await run;

    expect(sleep).toHaveBeenCalledTimes(3);
    expect(bucket.objects.size).toBe(0);
    const error = queries.find((q) => q.text.includes("SET status = 'error'"));
    expect(error.values).toEqual(['GitHub API 403 Forbidden', 'pub1', 'a.md']);
  });
});

describe('githubFetch errors', () => {
  const respond = (status, headers) =>
    vi.stubGlobal('fetch', async () => new Response('', { status, headers }));
  const fetchBlob = () => fetchGitHubFileStream('org/repo', 'sha1', 'token');
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reports a used-up rate limit with its reset time', async () => {
    respond(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700' });
    await expect(fetchBlob()).rejects.toMatchObject({
      name: 'GitHubRateLimitError',
      resetAt: 1_700_000,
    });
  });

  it('waits for retry-after on a secondary rate limit', async () => {
    vi.useFakeTimers({ now: 5_000 });
    respond(429, { 'retry-after': '60' });
    await expect(fetchBlob()).rejects.toMatchObject({ resetAt: 65_000 });
  });

  it('reports a 403 with requests left as a plain error', async () => {
    respond(403, { 'x-ratelimit-remaining': '4000' });
    const error = await fetchBlob().catch((e) => e);
    expect(error).not.toBeInstanceOf(GitHubRateLimitError);
    expect(error.message).toMatch(/GitHub API 403/);
  });
});

describe('fetchGitHubConfig', () => {
  const tree = makeTree([
    makeItem('config.json', 'other'),
    makeItem('site/config.json', 'sha1'),
  ]);
  const respond = (status, body = '', headers = {}) => {
    const fetchMock = vi.fn(
      async () => new Response(body, { status, headers }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const read = (path = 'site/config.json') =>
    fetchGitHubConfig('org/repo', tree, path, 'token');
  afterEach(() => vi.unstubAllGlobals());

  it('returns {} without a request when the tree has no config.json', async () => {
    const fetchMock = respond(500);
    expect(await read('docs/config.json')).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads the version in the tree, with non-ASCII paths and a byte order mark', async () => {
    const fetchMock = respond(200, '\uFEFF{"contentExclude":["/privé"]}');
    expect(await read()).toEqual({ contentExclude: ['/privé'] });
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/git\/blobs\/sha1$/);
  });

  it('rejects a file that is not UTF-8', async () => {
    respond(
      200,
      Uint8Array.from('{"contentExclude":["/privé"]}', (c) => c.charCodeAt(0)),
    );
    await expect(read()).rejects.toThrow(InvalidSiteConfigError);
  });

  it('treats an empty file and null lists as unset', async () => {
    respond(200, '\n');
    expect(await read()).toEqual({});
    respond(200, '{"contentInclude":null}');
    expect(await read()).toEqual({ contentInclude: null });
  });

  it.each([
    ['not found', 404, {}, /GitHub API 404/],
    ['server error', 500, {}, /GitHub API 500/],
    ['rate limit', 403, { 'retry-after': '60' }, /GitHub API 403/],
  ])('throws a retryable error on %s', async (_, status, headers, message) => {
    respond(status, '', headers);
    const error = await read().catch((e) => e);
    expect(error).not.toBeInstanceOf(InvalidSiteConfigError);
    expect(error.message).toMatch(message);
  });

  it.each([
    '{"contentExclude":["/my-notes",]}',
    '["/my-notes"]',
    'null',
    '{"contentExclude":"/my-notes"}',
    '{"contentInclude":["/my-notes",1]}',
  ])('rejects %s without quoting it', async (body) => {
    respond(200, body);
    const error = await read().catch((e) => e);
    expect(error).toBeInstanceOf(InvalidSiteConfigError);
    expect(error.message).toMatch(/config\.json/);
    expect(error.message).not.toMatch(/my-notes/);
  });
});
