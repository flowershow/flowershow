// Search indexing through the real Typesense client and the runtime's own
// `fetch` (workerd, via @cloudflare/vitest-plugin), with Typesense and PostHog
// mocked at the network boundary. In Oct 2026 a dependency bump made every
// Typesense request throw in workerd while Node-based tests passed, and the
// failure was swallowed, so new pages silently stayed out of search for a week.
import { setupNetwork } from '@msw/cloudflare';
import { HttpResponse, http } from 'msw';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from 'vitest';
import { getTypesenseClient } from '../../src/clients.js';
import { handleMessage } from '../../src/queue-consumer.js';

const env = {
  TYPESENSE_PROTOCOL: 'https',
  TYPESENSE_HOST: 'typesense.test',
  TYPESENSE_PORT: '443',
  TYPESENSE_API_KEY: 'ts-key',
  POSTHOG_KEY: 'ph-key',
  POSTHOG_HOST: 'https://posthog.test',
};
const DOCUMENTS_URL = 'https://typesense.test/collections/site-1/documents';

const network = setupNetwork();
// Any request without a handler fails, like a real outage would.
network.configure({ onUnhandledFrame: 'error' });

const posthogEvents = [];
const realSetTimeout = globalThis.setTimeout;

beforeAll(() => network.enable());
afterEach(() => {
  network.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => network.disable());

beforeEach(() => {
  posthogEvents.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Skip the pause between two tries; longer timers are not ours
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn, ms, ...args) =>
    realSetTimeout(fn, ms < 1000 ? 0 : ms, ...args),
  );
  network.use(
    http.post('https://posthog.test/capture/', async ({ request }) => {
      posthogEvents.push(await request.json());
      return HttpResponse.json({});
    }),
  );
});

// Answers the Typesense upsert with `respond()`, records the last request and
// counts them.
function mockUpsert(respond) {
  const received = { requests: 0 };
  network.use(
    http.post(DOCUMENTS_URL, async ({ request }) => {
      if (new URL(request.url).searchParams.get('action') !== 'upsert') return;
      received.requests += 1;
      received.headers = request.headers;
      received.body = await request.json();
      return respond();
    }),
  );
  return received;
}

// What workerd throws: a plain Error, not a TypeError.
const dropConnection = async () => {
  throw new Error('Network connection lost.');
};
const timeOut = async () => {
  throw new DOMException(
    'The operation was aborted due to timeout',
    'TimeoutError',
  );
};

// Gives the first `times` Typesense requests the outcome of `fail()` and counts
// them; later ones reach the network mock. Not via MSW's
// `HttpResponse.error()`: @mswjs/interceptors rejects the fetch promise before
// the caller awaits it, which workerd reports as an unhandled rejection.
function failTypesenseFetch(times = Infinity, fail = dropConnection) {
  const failed = { requests: 0 };
  const fetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const { url } = new Request(input, init);
    if (!url.startsWith('https://typesense.test') || failed.requests >= times) {
      return fetch(input, init);
    }
    failed.requests += 1;
    return fail();
  });
  return failed;
}

function createRecordingSql(rows = {}) {
  const queries = [];
  const sql = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ text, values });
    if (text.startsWith('INSERT INTO "Blob"')) return [{ id: 'blob-1' }];
    if (text.startsWith('DELETE FROM "Blob"')) return rows.deleted ?? [];
    return [];
  };
  return { sql, queries };
}

function createR2Storage(content) {
  const bytes = new TextEncoder().encode(content);
  return {
    type: 'r2',
    client: {
      head: async () => ({ customMetadata: { 'publish-id': 'pub-1' } }),
      get: async () => ({
        size: bytes.length,
        arrayBuffer: async () => bytes.buffer,
      }),
    },
  };
}

async function publish(markdown) {
  const { sql, queries } = createRecordingSql();
  await handleMessage({
    msg: {
      body: { action: 'PutObject', object: { key: 'site-1/main/raw/a.md' } },
      ack: vi.fn(),
    },
    storage: createR2Storage(markdown),
    sql,
    typesense: getTypesenseClient(env),
    env,
  });
  const update = queries.find((q) => q.text.startsWith('UPDATE "PublishFile"'));
  return {
    status: update.text.includes("status = 'error'") ? 'error' : 'success',
    error: update.text.includes("status = 'error'") ? update.values[0] : null,
  };
}

test('a published page is upserted to Typesense', async () => {
  const request = mockUpsert(() => HttpResponse.json({}));

  const result = await publish(
    '---\ntitle: Hello\nauthors: [Ada]\ntags: [maths]\n---\nBody #physics',
  );

  expect(result).toEqual({ status: 'success', error: null });
  expect(request.headers.get('x-typesense-api-key')).toBe('ts-key');
  expect(request.body).toMatchObject({
    id: 'blob-1',
    title: 'Hello',
    path: 'a.md',
    content: 'Body #physics',
    authors: ['Ada'],
    tags: ['maths', 'physics'],
  });
  expect(posthogEvents).toEqual([]);
});

test('a single scalar author is indexed as a one-item list', async () => {
  const request = mockUpsert(() => HttpResponse.json({}, { status: 201 }));

  const result = await publish('---\nauthors: Ada\n---\nBody');

  expect(result).toEqual({ status: 'success', error: null });
  expect(request.body.authors).toEqual(['Ada']);
});

test('a date with milliseconds is indexed as whole seconds', async () => {
  const request = mockUpsert(() => HttpResponse.json({}, { status: 201 }));

  const result = await publish(
    '---\ndate: 2026-07-17T06:13:44.205Z\n---\nBody',
  );

  expect(result).toEqual({ status: 'success', error: null });
  expect(request.body.date).toBe(1784268824);
});

test.each([
  [
    'a server error',
    async () => Response.json({ message: 'busy' }, { status: 503 }),
  ],
  [
    'a rate limit',
    async () => Response.json({ message: 'slow down' }, { status: 429 }),
  ],
  ['a dropped connection', dropConnection],
  ['a timeout', timeOut],
  [
    'a timeout while the response is read',
    async () => ({ ok: true, json: timeOut }),
  ],
])('%s is tried again and the page is indexed', async (_, fail) => {
  const request = mockUpsert(() => HttpResponse.json({}));
  failTypesenseFetch(1, fail);

  const result = await publish('# Hello');

  expect(result).toEqual({ status: 'success', error: null });
  expect(request.requests).toBe(1);
  expect(request.body).toMatchObject({ id: 'blob-1', content: '# Hello' });
  expect(posthogEvents).toEqual([]);
});

test('the second try gets a new, longer timeout', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  mockUpsert(() => HttpResponse.json({}));
  failTypesenseFetch(1);

  await publish('# Hello');

  expect(timeout.mock.calls).toEqual([[5000], [10_000]]);
});

test('a document Typesense rejects is an author-facing publish error and is reported', async () => {
  const request = mockUpsert(() =>
    HttpResponse.json(
      { message: 'Field `description` must be a string.' },
      { status: 400 },
    ),
  );

  const result = await publish('---\ndescription:\n  a: 1\n---\nBody');

  expect(result).toEqual({
    status: 'error',
    error: 'Not added to search: Field `description` must be a string.',
  });
  expect(request.requests).toBe(1);
  expect(posthogEvents).toHaveLength(1);
  expect(posthogEvents[0].properties).toMatchObject({
    source: 'worker_typesense_index',
    siteId: 'site-1',
    path: 'a.md',
    http_status: 400,
  });
});

test.each([
  ['an unreachable Typesense', () => failTypesenseFetch()],
  [
    'a Typesense server error',
    () =>
      mockUpsert(() => HttpResponse.json({ message: 'busy' }, { status: 503 })),
  ],
])('%s keeps the page published and is reported', async (_, breakTypesense) => {
  const typesense = breakTypesense();

  const result = await publish('# Hello');

  expect(typesense.requests).toBe(2);
  // Not the author's to fix, so the publish itself stays successful
  expect(result).toEqual({ status: 'success', error: null });
  expect(posthogEvents).toHaveLength(1);
  expect(posthogEvents[0].properties.source).toBe('worker_typesense_index');
});

test.each([
  [404, 0, 1],
  [500, 1, 2],
])(
  'deleting a page whose search delete returns %i reports %i error(s) after %i request(s)',
  async (status, reported, tries) => {
    let requests = 0;
    network.use(
      http.delete(`${DOCUMENTS_URL}/blob-1`, () => {
        requests += 1;
        return HttpResponse.json({ message: 'x' }, { status });
      }),
    );
    const { sql } = createRecordingSql({ deleted: [{ id: 'blob-1' }] });
    const msg = {
      body: { action: 'DeleteObject', object: { key: 'site-1/main/raw/a.md' } },
      ack: vi.fn(),
    };

    await handleMessage({
      msg,
      storage: { type: 'r2', client: { head: async () => null } },
      sql,
      typesense: getTypesenseClient(env),
      env,
    });

    expect(msg.ack).toHaveBeenCalled();
    expect(requests).toBe(tries);
    expect(posthogEvents).toHaveLength(reported);
    if (reported) {
      expect(posthogEvents[0].properties).toMatchObject({
        source: 'worker_typesense_delete',
        http_status: 500,
      });
    }
  },
);
