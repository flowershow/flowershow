import { expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ WorkflowEntrypoint: class {} }));

const queries = [];
let site;
let migrated = true;
vi.mock('../../src/clients.js', () => ({
  getPostgresClient: () =>
    Object.assign(
      async (strings) => {
        const text = strings.join('?');
        queries.push(text);
        if (!migrated && text.includes('preview_')) {
          throw Object.assign(new Error('no such column'), { code: '42703' });
        }
        if (text.includes('FROM "Site"')) return site ? [site] : [];
        if (text.includes('FROM "Publish"')) return [{ id: 'running' }];
        return [];
      },
      { end: async () => {} },
    ),
  getStorageClient: vi.fn(),
  getTypesenseClient: vi.fn(),
  validateEnv: vi.fn(),
}));

const { default: worker } = await import('../../src/worker.js');

async function sync(row, previewPublishId) {
  site = row;
  queries.length = 0;
  const terminate = vi.fn();
  const create = vi.fn(async () => ({ id: 'x' }));
  const response = await worker.fetch(
    new Request('https://worker/sync', {
      method: 'POST',
      headers: { Authorization: 'Bearer s' },
      body: JSON.stringify({
        siteId: 'site',
        ghRepository: 'o/r',
        ghBranch: 'main',
        githubInstallationId: '1',
        previewPublishId,
      }),
    }),
    {
      SYNC_TRIGGER_SECRET: 's',
      GITHUB_SYNC_WORKFLOW: { get: async () => ({ terminate }), create },
    },
    { waitUntil: () => {} },
  );
  return { response, terminate, create };
}

it('starts a live sync as before', async () => {
  const { response, terminate, create } = await sync({
    preview_pr_number: null,
  });
  expect(response.ok).toBe(true);
  expect(terminate).toHaveBeenCalled();
  expect(create.mock.calls[0][0].params).not.toHaveProperty('previewPublishId');
});

it('starts a live sync, but no preview, before the migration has run', async () => {
  migrated = false;
  try {
    const live = await sync({ id: 'site' });
    expect(live.create).toHaveBeenCalledOnce();
    const preview = await sync({ id: 'site' }, 'pub1');
    expect(preview.response.status).toBe(409);
    expect(preview.create).not.toHaveBeenCalled();
  } finally {
    migrated = true;
  }
});

it('starts the current build of a preview under the id the app chose', async () => {
  const { create } = await sync(
    { preview_pr_number: 42, preview_publish_id: 'pub1' },
    'pub1',
  );
  expect(create.mock.calls[0][0].id).toBe('pub1-github');
});

it.each([
  ['a preview build of a live site', { preview_pr_number: null }, 'pub1', 409],
  ['a live sync of a preview', { preview_pr_number: 42 }, undefined, 409],
  // 2xx: the app must carry on, as the newer build is running.
  [
    'an older build that arrives late',
    { preview_pr_number: 42, preview_publish_id: 'pub2' },
    'pub1',
    200,
  ],
])('%s stops and starts nothing', async (_, row, publishId, status) => {
  const { response, terminate, create } = await sync(row, publishId);
  expect(response.status).toBe(status);
  expect(terminate).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(queries).toHaveLength(1);
});
