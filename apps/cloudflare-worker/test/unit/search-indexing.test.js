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

beforeAll(() => network.enable());
afterEach(() => {
  network.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => network.disable());

beforeEach(() => {
  posthogEvents.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  network.use(
    http.post('https://posthog.test/capture/', async ({ request }) => {
      posthogEvents.push(await request.json());
      return HttpResponse.json({});
    }),
  );
});

// Answers the Typesense upsert with `respond()` and records the request.
function mockUpsert(respond) {
  const received = {};
  network.use(
    http.post(DOCUMENTS_URL, async ({ request }) => {
      if (new URL(request.url).searchParams.get('action') !== 'upsert') return;
      received.headers = request.headers;
      received.body = await request.json();
      return respond();
    }),
  );
  return received;
}

// Makes every Typesense request fail at the network level. Not via MSW's
// `HttpResponse.error()`: @mswjs/interceptors rejects the fetch promise before
// the caller awaits it, which workerd reports as an unhandled rejection.
function failTypesenseFetch() {
  const fetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    new Request(input, init).url.startsWith('https://typesense.test')
      ? Promise.reject(new TypeError('Network connection lost.'))
      : fetch(input, init),
  );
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
  sql.begin = async (fn) => fn(sql);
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
  let request;
  typesense()
    .intercept({ method: 'POST', path: UPSERT_PATH })
    .reply(201, (req) => {
      request = req;
      return {};
    });

  const result = await publish(
    '---\ndate: 2026-07-17T06:13:44.205Z\n---\nBody',
  );

  expect(result).toEqual({ status: 'success', error: null });
  expect(JSON.parse(request.body).date).toBe(1784268824);
});

test('a document Typesense rejects is an author-facing publish error and is reported', async () => {
  mockUpsert(() =>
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
  expect(posthogEvents).toHaveLength(1);
  expect(posthogEvents[0].properties).toMatchObject({
    source: 'worker_typesense_index',
    siteId: 'site-1',
    path: 'a.md',
    http_status: 400,
  });
});

test.each([
  ['an unreachable Typesense', failTypesenseFetch],
  [
    'a Typesense server error',
    () =>
      mockUpsert(() => HttpResponse.json({ message: 'busy' }, { status: 503 })),
  ],
])('%s keeps the page published and is reported', async (_, breakTypesense) => {
  breakTypesense();

  const result = await publish('# Hello');

  // Not the author's to fix, so the publish itself stays successful
  expect(result).toEqual({ status: 'success', error: null });
  expect(posthogEvents).toHaveLength(1);
  expect(posthogEvents[0].properties.source).toBe('worker_typesense_index');
});

test.each([
  [404, 0],
  [500, 1],
])(
  'deleting a page whose search delete returns %i reports %i error(s)',
  async (status, reported) => {
    network.use(
      http.delete(`${DOCUMENTS_URL}/blob-1`, () =>
        HttpResponse.json({ message: 'x' }, { status }),
      ),
    );
    const { sql } = createRecordingSql({ deleted: [{ id: 'blob-1' }] });
    const msg = {
      body: { action: 'DeleteObject', object: { key: 'site-1/main/raw/a.md' } },
      ack: vi.fn(),
    };

    await handleMessage({
      msg,
      storage: null,
      sql,
      typesense: getTypesenseClient(env),
      env,
    });

    expect(msg.ack).toHaveBeenCalled();
    expect(posthogEvents).toHaveLength(reported);
    if (reported) {
      expect(posthogEvents[0].properties).toMatchObject({
        source: 'worker_typesense_delete',
        http_status: 500,
      });
    }
  },
);
