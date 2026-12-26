// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/pr-previews/worker-reports', () => ({
  reportBuild: vi.fn(),
  endStalePreviews: vi.fn(async () => ({ ended: 2 })),
}));

import { env } from '@/env.mjs';
import {
  endStalePreviews,
  reportBuild,
} from '@/lib/pr-previews/worker-reports';
import { POST } from './route';

const post = (body: unknown, secret?: string) =>
  POST(
    new Request('http://x/api/internal/previews', {
      method: 'POST',
      headers: secret ? { 'x-internal-secret': secret } : {},
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  (env as any).INTERNAL_API_SECRET = 'shh';
});

it('refuses a missing or wrong secret, and an unset one', async () => {
  expect((await post({ endStale: true })).status).toBe(401);
  expect((await post({ endStale: true }, 'nope')).status).toBe(401);
  (env as any).INTERNAL_API_SECRET = undefined;
  expect((await post({ endStale: true })).status).toBe(401);
  expect(endStalePreviews).not.toHaveBeenCalled();
});

it('passes reports on and rejects anything else', async () => {
  const report = { siteId: 's', publishId: 'p', failure: 'too_large' };
  expect((await post(report, 'shh')).status).toBe(200);
  expect(reportBuild).toHaveBeenCalledWith(report);
  expect(await (await post({ endStale: true }, 'shh')).json()).toEqual({
    ended: 2,
  });
  expect((await post({ siteId: 's' }, 'shh')).status).toBe(400);
});
