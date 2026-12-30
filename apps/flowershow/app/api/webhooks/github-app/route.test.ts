// @vitest-environment node
import { createHmac } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const afterTasks: Array<() => unknown> = [];

vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => unknown) => {
    afterTasks.push(task);
  },
}));
vi.mock('@/env.mjs', () => ({
  env: { GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret' },
}));
vi.mock('@/server/db', () => ({
  default: {
    account: { findFirst: vi.fn() },
    gitHubInstallation: { upsert: vi.fn(), updateMany: vi.fn() },
    gitHubInstallationRepository: { createMany: vi.fn() },
  },
}));
vi.mock('@/lib/github', () => ({
  clearInstallationTokenCache: vi.fn(),
  getInstallationToken: vi.fn(),
}));
vi.mock('@/lib/cloudflare-worker', () => ({
  triggerGitHubSyncWorkflow: vi.fn(),
}));
vi.mock('@/lib/otel-logger', () => ({
  flushLogs: vi.fn(),
  log: vi.fn(),
  SeverityNumber: { INFO: 9 },
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));

import { clearInstallationTokenCache } from '@/lib/github';
import prisma from '@/server/db';
import { POST } from './route';

const upsert = prisma.gitHubInstallation.upsert as ReturnType<typeof vi.fn>;
const updateMany = prisma.gitHubInstallation.updateMany as ReturnType<
  typeof vi.fn
>;
const findAccount = prisma.account.findFirst as ReturnType<typeof vi.fn>;

const SUSPENDED_AT = '2026-12-29T10:00:00Z';
const octocat = { login: 'octocat', id: 1, node_id: 'x', type: 'User' };

const suspendedInstallation = (suspendedBy: typeof octocat | null) => ({
  id: 777,
  account: { id: 3003, login: 'my-org', type: 'Organization' },
  repository_selection: 'selected',
  suspended_at: SUSPENDED_AT,
  suspended_by: suspendedBy,
});

/**
 * Deliver an `installation` event and finish its deferred work. Signed with
 * the webhook secret unless `signature` overrides the header.
 */
async function deliver(payload: Record<string, unknown>, signature?: string) {
  const body = JSON.stringify(payload);
  const digest = createHmac('sha256', 'webhook-secret')
    .update(body)
    .digest('hex');
  const res = await POST(
    new Request('https://cloud.flowershow.app/api/webhooks/github-app', {
      method: 'POST',
      headers: {
        'x-github-event': 'installation',
        'x-hub-signature-256': signature ?? `sha256=${digest}`,
      },
      body,
    }),
  );
  for (const task of afterTasks.splice(0)) await task();
  return res;
}

describe('POST /api/webhooks/github-app', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    afterTasks.length = 0;
    findAccount.mockResolvedValue({ userId: 'user-1' });
    upsert.mockResolvedValue({ id: 'db-install-1' });
  });

  it('records a suspension with the login of the suspender and clears the token cache', async () => {
    const res = await deliver({
      action: 'suspend',
      installation: suspendedInstallation(octocat),
    });

    expect(res.status).toBe(200);
    expect(updateMany).toHaveBeenCalledWith({
      where: { installationId: BigInt(777) },
      data: { suspendedAt: new Date(SUSPENDED_AT), suspendedBy: 'octocat' },
    });
    expect(clearInstallationTokenCache).toHaveBeenCalledWith('777');
  });

  it('rejects a suspension whose signature does not match the body', async () => {
    const res = await deliver(
      {
        action: 'suspend',
        installation: suspendedInstallation(octocat),
      },
      `sha256=${'0'.repeat(64)}`,
    );

    expect(res.status).toBe(401);
    expect(updateMany).not.toHaveBeenCalled();
    expect(clearInstallationTokenCache).not.toHaveBeenCalled();
  });

  it('records a suspension when GitHub does not say who suspended it', async () => {
    await deliver({
      action: 'suspend',
      installation: suspendedInstallation(null),
    });

    expect(updateMany).toHaveBeenCalledWith({
      where: { installationId: BigInt(777) },
      data: { suspendedAt: new Date(SUSPENDED_AT), suspendedBy: null },
    });
  });

  it.each([
    ['octocat', octocat],
    [null, null],
  ])(
    'stores %s as the suspender when linking an already suspended installation',
    async (stored, suspendedBy) => {
      const res = await deliver({
        action: 'created',
        installation: suspendedInstallation(suspendedBy),
        repositories: [
          { id: 9, name: 'r9', full_name: 'my-org/r9', private: true },
        ],
        sender: { id: 1001, login: 'me' },
      });

      expect(res.status).toBe(200);
      expect(upsert).toHaveBeenCalledTimes(1);
      const suspension = {
        suspendedAt: new Date(SUSPENDED_AT),
        suspendedBy: stored,
      };
      expect(upsert.mock.calls[0]?.[0].create).toMatchObject(suspension);
      expect(upsert.mock.calls[0]?.[0].update).toMatchObject(suspension);
    },
  );
});
