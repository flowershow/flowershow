import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {} }));

// Each test loads the modules afresh, which is slow on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const actual = await vi.importActual('../../src/github.js');

const gitSha = (text) =>
  createHash('sha1').update(`blob ${text.length}\0${text}`).digest('hex');

/**
 * Run a sync against a fake bucket holding `objects`. `current(n)` says whether
 * this build is still the preview's current one at check n.
 */
async function runSync({
  site = { id: 'preview', preview_pr_number: 42, preview_of_id: 'live' },
  files, // path → text, on GitHub
  liveBlobs = [],
  objects = {},
  config = {},
  current = () => true,
  previewPublishId = 'pub1',
}) {
  vi.resetModules();
  const store = new Map(Object.entries(objects));
  const bucket = {
    put: async (key, value) => store.set(key, await new Response(value).text()),
    get: async (key) =>
      store.has(key)
        ? {
            size: store.get(key).length,
            body: new Response(store.get(key)).body,
            text: async () => store.get(key),
            json: async () => JSON.parse(store.get(key)),
            arrayBuffer: async () =>
              new TextEncoder().encode(store.get(key)).buffer,
          }
        : null,
    delete: async (keys) => {
      for (const key of [keys].flat()) store.delete(key);
    },
    list: async ({ prefix }) => ({
      objects: [...store.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key })),
      truncated: false,
    }),
  };
  const tree = Object.entries(files).map(([path, file]) => ({
    path,
    type: 'blob',
    sha: gitSha(file.text ?? file),
    size: file.size ?? file.length,
  }));
  const downloads = [];
  const queries = [];
  const reports = [];
  let checks = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, init) => {
      reports.push(JSON.parse(init.body));
      return new Response('{}');
    }),
  );
  vi.doMock('../../src/utils.js', () => ({
    captureError: vi.fn(),
    generateId: () => 'id',
  }));
  vi.doMock('../../src/github.js', () => ({
    ...actual,
    getGitHubInstallationToken: async () => 'token',
    fetchGitHubConfig: async () => {
      if (config instanceof Error) throw config;
      return config;
    },
    fetchGitHubRepoTree: async () => ({ tree }),
    fetchGitHubFileStream: async (_repo, sha) => {
      const { path } = tree.find((item) => item.sha === sha);
      downloads.push(path);
      return new Response(files[path]).body;
    },
  }));
  const sql = async (strings, ...values) => {
    const text = strings.join('?');
    queries.push({ text, values });
    if (text.includes('preview_publish_id =')) {
      return current(checks++) ? [{ id: site.id }] : [];
    }
    if (text.includes('FROM "Site"')) return [site];
    if (text.includes('FROM "Blob"')) {
      return values[0] === site.preview_of_id ? liveBlobs : [];
    }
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
  const createFinalizer = vi.fn();
  workflow.env = {
    NEXTJS_APP_URL: 'https://app.example',
    INTERNAL_API_SECRET: 'shh',
    PUBLISH_FINALIZER_WORKFLOW: { create: createFinalizer },
  };
  const error = await workflow
    .run(
      {
        instanceId: 'pub1-github',
        payload: {
          publishId: 'pub1',
          siteId: site.id,
          ghRepository: 'org/repo',
          ghBranch: 'headsha',
          rootDir: '',
          githubInstallationId: '1',
          previewPublishId,
        },
      },
      { do: (_name, fn) => fn(), sleep: vi.fn() },
    )
    .then(
      () => null,
      (err) => err,
    );
  return { error, store, downloads, queries, reports, createFinalizer };
}

const published = (store, siteId) =>
  Object.fromEntries(
    [...store].filter(([k]) => k.startsWith(`${siteId}/main/raw/`)),
  );

afterEach(() => vi.unstubAllGlobals());

describe('pull request preview builds', () => {
  it('copies unchanged files from the live site and never writes there', async () => {
    const live = {
      'live/main/raw/same.md': 'same',
      'live/main/raw/gone.md': 'gone',
      // The live row says "raced", but a publish has just replaced the file.
      'live/main/raw/raced.md': 'xxxxx',
    };
    const { error, store, downloads, createFinalizer } = await runSync({
      files: { 'same.md': 'same', 'new.md': 'new!', 'raced.md': 'raced' },
      liveBlobs: [
        { path: 'same.md', sha: gitSha('same') },
        { path: 'gone.md', sha: gitSha('gone') },
        { path: 'raced.md', sha: gitSha('raced') },
      ],
      objects: live,
    });
    expect(error).toBeNull();
    expect(downloads.sort()).toEqual(['new.md', 'raced.md']);
    expect(published(store, 'live')).toEqual(live);
    expect(published(store, 'preview')).toEqual({
      'preview/main/raw/same.md': 'same',
      'preview/main/raw/new.md': 'new!',
      'preview/main/raw/raced.md': 'raced',
    });
    expect(createFinalizer.mock.calls[0][0].params.previewPublishId).toBe(
      'pub1',
    );
  });

  it.each([
    ['a preview build of a live site', { id: 'live' }, 'pub1'],
    [
      'a live sync of a preview',
      { id: 'preview', preview_pr_number: 42, preview_of_id: 'live' },
      null,
    ],
  ])('refuses %s', async (_, site, previewPublishId) => {
    const { error, store } = await runSync({
      site,
      previewPublishId,
      files: { 'a.md': 'a' },
    });
    expect(error?.message).toMatch(/preview can/);
    expect(store.size).toBe(0);
  });

  it('stops at the next batch once the preview ended, without a report', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 45 }, (_, i) => [`${i}.md`, `text ${i}`]),
    );
    const { error, store, queries, reports } = await runSync({
      files,
      current: (check) => check < 2, // the plan and the first batch
    });
    expect(error).toBeNull();
    expect(Object.keys(published(store, 'preview'))).toHaveLength(20);
    expect(reports).toEqual([]);
    expect(
      queries.some(
        (q) => q.text.includes('SET status =') && q.values[0] === 'canceled',
      ),
    ).toBe(true);
  });

  it.each([
    [
      'too large',
      'too_large',
      { files: { 'big.bin': { text: 'x', size: 1024 ** 3 + 1 } } },
    ],
    [
      'left with an invalid config.json',
      'bad_config',
      {
        files: { 'a.md': 'a' },
        config: new actual.InvalidSiteConfigError('config.json is not valid'),
      },
    ],
  ])('fails when %s, and publishes nothing', async (_, failure, options) => {
    const { error, store, reports } = await runSync(options);
    expect(error).not.toBeNull();
    expect(store.size).toBe(0);
    expect(reports).toEqual([
      { siteId: 'preview', publishId: 'pub1', failure },
    ]);
  });
});
