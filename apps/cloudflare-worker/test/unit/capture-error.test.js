// The `$exception` event as PostHog receives it. PostHog drops an event without
// `$exception_list`, and its fingerprint decides which events share an issue.
import { setupNetwork } from '@msw/cloudflare';
import { HttpResponse, http } from 'msw';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from 'vitest';
import { captureError, maskErrorMessage } from '../../src/utils.js';

const env = {
  POSTHOG_KEY: 'ph-key',
  POSTHOG_HOST: 'https://posthog.test',
};

const network = setupNetwork();
network.configure({ onUnhandledFrame: 'error' });

const posthogEvents = [];

beforeAll(() => network.enable());
afterEach(() => network.resetHandlers());
afterAll(() => network.disable());

beforeEach(() => {
  posthogEvents.length = 0;
  network.use(
    http.post('https://posthog.test/capture/', async ({ request }) => {
      posthogEvents.push(await request.json());
      return HttpResponse.json({});
    }),
  );
});

async function fingerprints(...errors) {
  for (const properties of errors) await captureError(env, properties);
  expect(posthogEvents).toHaveLength(errors.length);
  return posthogEvents.map((e) => e.properties.$exception_fingerprint);
}

test('the event carries the exception and the caller’s own properties', async () => {
  const properties = {
    source: 'worker_process_file',
    siteId: 'site-1',
    path: 'notes/a.md',
    http_status: 503,
    error_name: 'TypeError',
    error_message: 'Could not read notes/a.md',
  };

  await captureError(env, properties);

  expect(posthogEvents).toHaveLength(1);
  expect(posthogEvents[0]).toMatchObject({
    api_key: 'ph-key',
    event: '$exception',
    distinct_id: 'system',
    properties: {
      ...properties,
      $exception_list: [
        {
          type: 'TypeError',
          value: 'Could not read notes/a.md',
          mechanism: { handled: true, synthetic: false },
        },
      ],
      $exception_level: 'error',
      $issue_name: 'worker_process_file: TypeError',
    },
  });
});

test.each([
  [
    'site id in a Typesense URL',
    {
      siteId: 'site-a',
      path: 'a.md',
      error_message:
        'Typesense POST /collections/site-a/documents?action=upsert: 503 Not Ready',
    },
    {
      siteId: 'site-b',
      path: 'b.md',
      error_message:
        'Typesense POST /collections/site-b/documents?action=upsert: 503 Not Ready',
    },
  ],
  [
    'file path, also with regex characters or the site id in it',
    {
      siteId: 'site-a',
      path: 'notes/a (1)+[x].md',
      error_message: 'Object not found: site-a/main/raw/notes/a (1)+[x].md',
    },
    {
      siteId: 'site-b',
      path: 'site-b/b.md',
      error_message: 'Object not found: site-b/main/raw/site-b/b.md',
    },
  ],
  [
    'repository and sha in a GitHub URL',
    {
      siteId: 'site-a',
      error_message:
        'GitHub API 404 Not Found: /repos/a/b/git/blobs/3b18e512dba79e4c8300dd08aeb37f8e728b8dad',
    },
    {
      siteId: 'site-b',
      error_message:
        'GitHub API 404 Not Found: /repos/c/d/git/blobs/ce013625030ba8dba906f756967f9e9ca394464a',
    },
  ],
  [
    'repository name in a sentence',
    {
      repository: 'acme/notes',
      error_message:
        'GitHub returned only part of the file list of acme/notes (over 100,000 entries or 7 MB). Sync stopped so that no files are deleted from the site.',
    },
    {
      repository: 'jane/my.garden',
      error_message:
        'GitHub returned only part of the file list of jane/my.garden (over 100,000 entries or 7 MB). Sync stopped so that no files are deleted from the site.',
    },
  ],
  [
    'repository and branch in a GitHub URL',
    {
      repository: 'acme/notes',
      error_message:
        'GitHub API 404 Not Found: /repos/acme/notes/git/trees/feature%2Fx?recursive=1',
    },
    {
      repository: 'jane/my.garden',
      error_message:
        'GitHub API 404 Not Found: /repos/jane/my.garden/git/trees/main?recursive=1',
    },
  ],
  [
    'sizes, also when one has many more digits',
    { error_message: 'Read 10234 of 20480 bytes' },
    { error_message: 'Read 4096 of 104857600 bytes' },
  ],
])('the same failure is one issue: %s', async (_name, first, second) => {
  const [a, b] = await fingerprints(
    { source: 'worker_test', error_name: 'Error', ...first },
    { source: 'worker_test', error_name: 'Error', ...second },
  );

  expect(a).toBe(b);
});

test('different failures are different issues', async () => {
  const error = {
    source: 'worker_typesense_index',
    siteId: 'site-a',
    path: 'a.md',
    error_name: 'Error',
    error_message:
      'Typesense POST /collections/site-a/documents: 503 Not Ready',
  };

  const all = await fingerprints(
    error,
    // Same source and type, another message
    {
      ...error,
      error_message:
        'Typesense POST /collections/site-a/documents: 400 Bad field',
    },
    { ...error, error_name: 'TimeoutError' },
    { ...error, source: 'worker_typesense_delete' },
  );

  expect(new Set(all).size).toBe(4);
});

test('the HTTP status of a GitHub request separates issues', async () => {
  const url = '/repos/acme/notes/git/trees/main?recursive=1';
  const error = {
    source: 'workflow_github_sync',
    repository: 'acme/notes',
    error_name: 'Error',
  };

  const [notFound, serverError] = await fingerprints(
    { ...error, error_message: `GitHub API 404 Error: ${url}` },
    { ...error, error_message: `GitHub API 500 Error: ${url}` },
  );

  expect(notFound).not.toBe(serverError);
});

test('an error without message, name, site or path is still reported', async () => {
  await captureError(env, {
    source: 'worker_queue',
    siteId: undefined,
    path: undefined,
    error_message: undefined,
    error_name: undefined,
  });
  await captureError(env, {});

  expect(posthogEvents).toHaveLength(2);
  for (const { properties } of posthogEvents) {
    expect(properties.$exception_list).toMatchObject([
      { type: 'Error', value: '' },
    ]);
  }
  expect(posthogEvents.map((e) => e.properties.$issue_name)).toEqual([
    'worker_queue: Error',
    'worker: Error',
  ]);
});

test('nothing is sent without a PostHog key', async () => {
  await captureError(
    { POSTHOG_HOST: env.POSTHOG_HOST },
    { source: 'worker_queue', error_message: 'boom' },
  );

  expect(posthogEvents).toEqual([]);
});

test('ids are masked, while words and status codes stay readable', () => {
  expect(
    maskErrorMessage(
      'Installation clx3k2v9d0000abcd (9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f) failed: 404',
    ),
  ).toBe('Installation <id> (<id>) failed: 404');
});

test('a very short path, site id or repository leaves the message intact', () => {
  const message = 'Typesense request failed: 503 Not Ready';

  expect(maskErrorMessage(message, { path: 'e' })).toBe(message);
  expect(maskErrorMessage(message, { siteId: 'es' })).toBe(message);
  expect(maskErrorMessage(message, { repository: 'r' })).toBe(message);
});

test('a long message is cut only after its ids are masked', () => {
  const sha = '3b18e512dba79e4c8300dd08aeb37f8e728b8dad';

  const masked = maskErrorMessage(
    `${'x '.repeat(95)}${sha} ${'y '.repeat(50)}`,
  );

  expect(masked).toHaveLength(200);
  expect(masked).toContain('<id>');
});
