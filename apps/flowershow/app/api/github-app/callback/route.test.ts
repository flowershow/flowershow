// @vitest-environment node
import { SignJWT } from 'jose';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: {
    NEXTAUTH_SECRET: 'test-secret',
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    GITHUB_APP_ID: '1',
    GITHUB_APP_PRIVATE_KEY: '',
    GITHUB_APP_CLIENT_ID: 'client-id',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
  },
}));
vi.mock('@/server/db', () => ({
  default: {
    account: { findMany: vi.fn() },
    gitHubInstallation: { findUnique: vi.fn(), upsert: vi.fn() },
    gitHubInstallationRepository: {
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('jsonwebtoken', () => ({ default: { sign: () => 'app-jwt' } }));
vi.mock('@/lib/github', () => ({
  getInstallationTokenByGitHubId: vi.fn(async () => 'installation-token'),
}));
vi.mock('@/lib/otel-logger', () => ({
  flushLogs: vi.fn(),
  log: vi.fn(),
  SeverityNumber: { INFO: 9, WARN: 13 },
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn(),
  }),
}));

import { getServerSession } from 'next-auth';
import { getInstallationTokenByGitHubId } from '@/lib/github';
import { createInstallState } from '@/lib/github-install-state';
import prisma from '@/server/db';
import { GET } from './route';

const upsert = prisma.gitHubInstallation.upsert as ReturnType<typeof vi.fn>;
const findUnique = prisma.gitHubInstallation.findUnique as ReturnType<
  typeof vi.fn
>;
const findAccounts = prisma.account.findMany as ReturnType<typeof vi.fn>;
const createMany = prisma.gitHubInstallationRepository.createMany as ReturnType<
  typeof vi.fn
>;
const session = getServerSession as ReturnType<typeof vi.fn>;

const COOKIE = '__Host-fs_gh_install';
const USER_ID = 'user-1';
const USER_GITHUB_ID = 1001;
const OTHER_GITHUB_ID = 2002;

function callback(params: Record<string, string>, nonce?: string) {
  const url = new URL('https://cloud.flowershow.app/api/github-app/callback');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers: Record<string, string> = {};
  if (nonce !== undefined) headers.cookie = `${COOKIE}=${nonce}`;
  return GET(new NextRequest(url, { headers }));
}

/** A callback carrying a valid state whose nonce cookie is in the browser. */
async function install(params: Record<string, string>, userId = USER_ID) {
  const { state, nonce } = await createInstallState(userId);
  return callback({ setup_action: 'install', ...params, state }, nonce);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Account = { id: number; login: string; type: 'User' | 'Organization' };

/** Fake repos with ids at or above this are public. */
const PUBLIC_REPO_IDS_FROM = 1000;

/**
 * Fake GitHub. `installation` is what GET /app/installations/:id returns and
 * `repos` the repo ids in it. A valid `code` exchanges for a token whose user
 * sees `userInstallations` (one page per inner array) and can read
 * `userRepos` in the installation (defaults to all of `repos`).
 */
function fakeGitHub({
  installation,
  repos = [9],
  userInstallations = [[]],
  userRepos,
  codeValid = true,
  total = repos.length,
}: {
  installation: {
    id: number;
    account: Account;
    suspended_at?: string;
    suspended_by?: Account & { node_id: string };
  };
  repos?: number[];
  userInstallations?: number[][];
  userRepos?: number[];
  codeValid?: boolean;
  /** GitHub's own count; higher when the list changed while being read. */
  total?: number;
}) {
  const repo = (id: number) => ({
    id,
    name: `r${id}`,
    full_name: `x/r${id}`,
    private: id < PUBLIC_REPO_IDS_FROM,
  });
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const auth = new Headers(init?.headers).get('authorization');
    if (url.href === 'https://github.com/login/oauth/access_token') {
      expect(init?.method).toBe('POST');
      return codeValid
        ? json({ access_token: 'user-token', token_type: 'bearer' })
        : json({ error: 'bad_verification_code' });
    }
    if (url.pathname === `/app/installations/${installation.id}`) {
      return json({
        repository_selection: 'all',
        suspended_at: null,
        suspended_by: null,
        ...installation,
      });
    }
    if (url.pathname.startsWith('/app/installations/')) {
      return json({ message: 'Not Found' }, 404);
    }
    if (url.pathname === '/user/installations') {
      if (auth !== 'Bearer user-token') return json({}, 401);
      const page = Number(url.searchParams.get('page') ?? '1');
      const ids = userInstallations[page - 1] ?? [];
      return json({
        total_count: userInstallations.flat().length,
        installations: ids.map((id) => ({ id })),
      });
    }
    if (
      url.pathname === `/user/installations/${installation.id}/repositories`
    ) {
      if (auth !== 'Bearer user-token') return json({}, 401);
      const visible = userRepos ?? repos;
      return json({
        total_count: visible.length,
        repositories: visible.map(repo),
      });
    }
    if (url.pathname === '/installation/repositories') {
      expect(auth).toBe('Bearer installation-token');
      return json({ total_count: total, repositories: repos.map(repo) });
    }
    throw new Error(`unexpected fetch ${url.href}`);
  });
}

function location(res: Response) {
  return new URL(res.headers.get('location') ?? '');
}

const orgInstall = (id: number, login = 'my-org') => ({
  id,
  account: { id: 3003, login, type: 'Organization' as const },
});

describe('GET /api/github-app/callback', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchSpy);
    session.mockResolvedValue({ user: { id: USER_ID } });
    findAccounts.mockResolvedValue([
      { providerAccountId: String(USER_GITHUB_ID) },
    ]);
    findUnique.mockResolvedValue(null);
    upsert.mockImplementation(async () => ({ id: 'db-install-1' }));
  });

  it('sends a non-owner install request to the "request sent" page without touching GitHub or the DB', async () => {
    // GitHub redirects here with setup_action=request and NO installation_id
    // when an org member who is not an owner requests the app.
    const res = await callback({ setup_action: 'request', state: 'whatever' });

    expect(res.status).toBe(307);
    expect(location(res).pathname).toBe('/api/github-app/callback-success');
    expect(location(res).searchParams.get('setup_action')).toBe('request');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('handles a request redirect that carries no state', async () => {
    const res = await callback({ setup_action: 'request' });
    expect(location(res).pathname).toBe('/api/github-app/callback-success');
    expect(location(res).searchParams.get('setup_action')).toBe('request');
  });

  it('still rejects an install callback with no installation_id', async () => {
    const res = await callback({ setup_action: 'install', state: 'x' });
    expect(location(res).searchParams.get('error')).toBe(
      'missing_installation_id',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects a non-numeric installation_id', async () => {
    const res = await install({ installation_id: '1/../../app' });
    expect(location(res).searchParams.get('error')).toBe(
      'missing_installation_id',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still rejects an install callback with an invalid state', async () => {
    const res = await callback({
      setup_action: 'install',
      installation_id: '123',
      state: 'not-a-jwt',
    });
    expect(location(res).searchParams.get('error')).toBe('state_expired');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  describe('verifying the user can access the installation', () => {
    it('rejects a forged installation id belonging to someone else', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 555,
            account: { id: OTHER_GITHUB_ID, login: 'victim', type: 'User' },
          },
        }),
      );
      const res = await install({ installation_id: '555' });
      expect(location(res).pathname).toBe('/api/github-app/callback-success');
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
      expect(createMany).not.toHaveBeenCalled();
    });

    it("rejects a forged org installation id when there's no code, without minting an installation token", async () => {
      vi.stubGlobal('fetch', fakeGitHub({ installation: orgInstall(556) }));
      const res = await install({ installation_id: '556' });
      expect(getInstallationTokenByGitHubId).not.toHaveBeenCalled();
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('accepts the user’s own personal installation', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 777,
            account: { id: USER_GITHUB_ID, login: 'me', type: 'User' },
          },
        }),
      );
      const res = await install({ installation_id: '777' });
      expect(location(res).pathname).toBe('/api/github-app/callback-success');
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0]?.[0].create).toMatchObject({
        installationId: BigInt(777),
        userId: USER_ID,
      });
      expect(createMany).toHaveBeenCalledTimes(1);
    });

    it('stores the login of whoever suspended the installation', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 777,
            account: { id: USER_GITHUB_ID, login: 'me', type: 'User' },
            suspended_at: '2026-12-29T10:00:00Z',
            suspended_by: {
              login: 'octocat',
              id: 1,
              node_id: 'x',
              type: 'User',
            },
          },
        }),
      );
      const res = await install({ installation_id: '777' });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
      const suspension = {
        suspendedAt: new Date('2026-12-29T10:00:00Z'),
        suspendedBy: 'octocat',
      };
      expect(upsert.mock.calls[0]?.[0].create).toMatchObject(suspension);
      expect(upsert.mock.calls[0]?.[0].update).toMatchObject(suspension);
    });

    it('accepts an org installation that the code-verified user can fully access', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(888),
          repos: [9, 10],
          userInstallations: [[111, 888]],
        }),
      );
      const res = await install({ installation_id: '888', code: 'good-code' });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0]?.[0].create).toMatchObject({
        installationId: BigInt(888),
        userId: USER_ID,
      });
    });

    it('finds the installation on a later page of /user/installations', async () => {
      const firstPage = Array.from({ length: 100 }, (_, i) => 10_000 + i);
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(888),
          userInstallations: [firstPage, [888]],
        }),
      );
      const res = await install({ installation_id: '888', code: 'good-code' });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
    });

    it('rejects an org installation that the code-verified user cannot access', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(999, 'victim-org'),
          userInstallations: [[111]],
        }),
      );
      const res = await install({ installation_id: '999', code: 'good-code' });
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects when the list of repositories to check is incomplete', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(888),
          userInstallations: [[888]],
          total: 2,
        }),
      );
      const res = await install({ installation_id: '888', code: 'good-code' });
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('does not require explicit access to public repos in the installation', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(888),
          repos: [9, 1000],
          userInstallations: [[888]],
          userRepos: [9],
        }),
      );
      const res = await install({ installation_id: '888', code: 'good-code' });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
    });

    it('rejects an org installation when the user can read only some of its private repos', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(888),
          repos: [9, 10, 11],
          userInstallations: [[888]],
          userRepos: [9],
        }),
      );
      const res = await install({ installation_id: '888', code: 'good-code' });
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects an org installation when the code cannot be exchanged', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: orgInstall(888),
          userInstallations: [[888]],
          codeValid: false,
        }),
      );
      const res = await install({ installation_id: '888', code: 'bad-code' });
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('refreshes an installation the user is already linked to (e.g. by the signed webhook)', async () => {
      findUnique.mockResolvedValue({ id: 'db-install-1' });
      vi.stubGlobal('fetch', fakeGitHub({ installation: orgInstall(888) }));
      const res = await install({
        setup_action: 'update',
        installation_id: '888',
      });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
    });
  });

  describe('binding state to this browser and the signed-in user', () => {
    const personal = () =>
      fakeGitHub({
        installation: {
          id: 777,
          account: { id: USER_GITHUB_ID, login: 'me', type: 'User' },
        },
      });

    it('rejects a state whose nonce cookie is not in this browser', async () => {
      const fake = fakeGitHub({
        installation: orgInstall(888, 'victim-org'),
        userInstallations: [[888]],
      });
      vi.stubGlobal('fetch', fake);
      // The attacker's state, completed in the victim's browser, which holds
      // no (or its own) nonce cookie.
      const { state } = await createInstallState(USER_ID);
      for (const nonce of [undefined, 'victims-own-nonce']) {
        const res = await callback(
          {
            setup_action: 'install',
            installation_id: '888',
            code: 'victims-code',
            state,
          },
          nonce,
        );
        expect(location(res).searchParams.get('error')).toBe('state_expired');
      }
      expect(fake).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    });

    it('clears the nonce cookie so the state cannot be reused', async () => {
      vi.stubGlobal('fetch', personal());
      const res = await install({ installation_id: '777' });
      const setCookie = res.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain(`${COOKIE}=;`);
      expect(setCookie).toMatch(/Max-Age=0/i);
    });

    it('clears the nonce cookie on a refused callback too', async () => {
      vi.stubGlobal('fetch', fakeGitHub({ installation: orgInstall(556) }));
      const res = await install({ installation_id: '556' });
      expect(res.headers.get('set-cookie') ?? '').toMatch(/Max-Age=0/i);
    });

    it('rejects a state when the browser is signed in as someone else', async () => {
      session.mockResolvedValue({ user: { id: 'someone-else' } });
      const fake = personal();
      vi.stubGlobal('fetch', fake);
      const res = await install({ installation_id: '777' });
      expect(location(res).searchParams.get('error')).toBe('session_mismatch');
      expect(fake).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects a state when the browser is signed out', async () => {
      session.mockResolvedValue(null);
      const res = await install({ installation_id: '777' });
      expect(location(res).searchParams.get('error')).toBe('session_mismatch');
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects an expired state', async () => {
      const state = await new SignJWT({ userId: USER_ID, nonce: 'n' })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
        .sign(new TextEncoder().encode('test-secret'));
      const res = await callback(
        { setup_action: 'install', installation_id: '777', state },
        'n',
      );
      expect(location(res).searchParams.get('error')).toBe('state_expired');
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects a state without an expiry or without a nonce', async () => {
      const secret = new TextEncoder().encode('test-secret');
      const noExp = await new SignJWT({ userId: USER_ID, nonce: 'n' })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .sign(secret);
      const noNonce = await new SignJWT({ userId: USER_ID })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(secret);
      for (const state of [noExp, noNonce]) {
        const res = await callback(
          { setup_action: 'install', installation_id: '777', state },
          'n',
        );
        expect(location(res).searchParams.get('error')).toBe('state_expired');
      }
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects a state signed with another algorithm', async () => {
      const state = await new SignJWT({ userId: USER_ID, nonce: 'n' })
        .setProtectedHeader({ alg: 'HS512' })
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(new TextEncoder().encode('test-secret'));
      const res = await callback(
        { setup_action: 'install', installation_id: '777', state },
        'n',
      );
      expect(location(res).searchParams.get('error')).toBe('state_expired');
    });
  });
});
