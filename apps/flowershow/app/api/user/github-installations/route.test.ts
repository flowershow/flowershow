// @vitest-environment node
import { ListGitHubInstallationsResponseSchema } from '@flowershow/api-contract';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';

vi.mock('@/lib/cli-auth', () => ({
  checkCliVersion: vi.fn(() => null),
  validateAccessToken: vi.fn(),
}));
vi.mock('@/lib/server-posthog', () => ({ default: vi.fn() }));
vi.mock('@/server/db', () => ({
  default: { gitHubInstallation: { findMany: vi.fn() } },
}));

import { validateAccessToken } from '@/lib/cli-auth';
import prisma from '@/server/db';
import { GET } from './route';

const auth = validateAccessToken as ReturnType<typeof vi.fn>;
const findMany = prisma.gitHubInstallation.findMany as ReturnType<typeof vi.fn>;
const get = () =>
  GET(new NextRequest('http://localhost/api/user/github-installations'));

it('needs a token', async () => {
  auth.mockResolvedValue(null);
  expect((await get()).status).toBe(401);
  expect(findMany).not.toHaveBeenCalled();
});

it("lists only the caller's installations", async () => {
  auth.mockResolvedValue({ userId: 'u1' });
  findMany.mockResolvedValue([
    {
      accountLogin: 'acme',
      accountType: 'Organization',
      suspendedAt: null,
      repositories: [{ repositoryFullName: 'acme/a', isPrivate: true }],
    },
  ]);
  const body = ListGitHubInstallationsResponseSchema.parse(
    await (await get()).json(),
  );
  expect(findMany.mock.calls[0]![0].where).toEqual({ userId: 'u1' });
  expect(body.installations).toEqual([
    {
      account: 'acme',
      accountType: 'Organization',
      suspended: false,
      repositories: [{ fullName: 'acme/a', isPrivate: true }],
    },
  ]);
});
