// @vitest-environment node
import { SignJWT } from 'jose';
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
    gitHubInstallationRepository: { deleteMany: vi.fn(), createMany: vi.fn() },
  },
}));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('jsonwebtoken', () => ({ default: { sign: () => 'app-jwt' } }));
vi.mock('@/lib/github', () => ({
  getInstallationToken: vi.fn(async () => 'installation-token'),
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
import prisma from '@/server/db';
import { GET } from './route';

const upsert = prisma.gitHubInstallation.upsert as ReturnType<typeof vi.fn>;
const findUnique = prisma.gitHubInstallation.findUnique as ReturnType<
  typeof vi.fn
>;
const findAccounts = prisma.account.findMany as ReturnType<typeof vi.fn>;
const session = getServerSession as ReturnType<typeof vi.fn>;

const USER_ID = 'user-1';
const USER_GITHUB_ID = 1001;
const OTHER_GITHUB_ID = 2002;

function callback(params: Record<string, string>) {
  const url = new URL('https://cloud.flowershow.app/api/github-app/callback');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return GET(new Request(url));
}

async function stateFor(userId: string, expiresIn = '15m') {
  return new SignJWT({ userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode('test-secret'));
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type Account = { id: number; login: string; type: 'User' | 'Organization' };

/**
 * Fake GitHub. `installation` is what GET /app/installations/:id returns;
 * `userInstallations` is what GET /user/installations lists for the token a
 * valid `code` exchanges for.
 */
function fakeGitHub({
  installation,
  userInstallations = [],
  codeValid = true,
}: {
  installation: { id: number; account: Account };
  userInstallations?: number[];
  codeValid?: boolean;
}) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    if (url.href === 'https://github.com/login/oauth/access_token') {
      expect(init?.method).toBe('POST');
      return codeValid
        ? json({ access_token: 'user-token', token_type: 'bearer' })
        : json({ error: 'bad_verification_code' });
    }
    if (url.pathname === `/app/installations/${installation.id}`) {
      return json({
        ...installation,
        repository_selection: 'all',
        suspended_at: null,
        suspended_by: null,
      });
    }
    if (url.pathname.startsWith('/app/installations/')) {
      return json({ message: 'Not Found' }, 404);
    }
    if (url.pathname === '/user/installations') {
      const auth = new Headers(init?.headers).get('authorization');
      if (auth !== 'Bearer user-token') return json({}, 401);
      const page = Number(url.searchParams.get('page') ?? '1');
      return json({
        total_count: userInstallations.length,
        installations:
          page === 1 ? userInstallations.map((id) => ({ id })) : [],
      });
    }
    if (url.pathname === '/installation/repositories') {
      return json({
        total_count: 1,
        repositories: [
          { id: 9, name: 'notes', full_name: 'x/notes', private: true },
        ],
      });
    }
    throw new Error(`unexpected fetch ${url.href}`);
  });
}

function location(res: Response) {
  return new URL(res.headers.get('location') ?? '');
}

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

  it('still rejects an install callback with an invalid state', async () => {
    const res = await callback({
      setup_action: 'install',
      installation_id: '123',
      state: 'not-a-jwt',
    });
    expect(location(res).searchParams.get('error')).toBe('invalid_state');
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
      const res = await callback({
        setup_action: 'install',
        installation_id: '555',
        state: await stateFor(USER_ID),
      });
      expect(location(res).pathname).toBe('/api/github-app/callback-success');
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it("rejects a forged org installation id when there's no code", async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 556,
            account: { id: 3003, login: 'victim-org', type: 'Organization' },
          },
        }),
      );
      const res = await callback({
        setup_action: 'install',
        installation_id: '556',
        state: await stateFor(USER_ID),
      });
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
      const res = await callback({
        setup_action: 'install',
        installation_id: '777',
        state: await stateFor(USER_ID),
      });
      expect(location(res).pathname).toBe('/api/github-app/callback-success');
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0]?.[0].create).toMatchObject({
        installationId: BigInt(777),
        userId: USER_ID,
      });
    });

    it('accepts an org installation that the code-verified user can access', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 888,
            account: { id: 3003, login: 'my-org', type: 'Organization' },
          },
          userInstallations: [111, 888],
        }),
      );
      const res = await callback({
        setup_action: 'install',
        installation_id: '888',
        code: 'good-code',
        state: await stateFor(USER_ID),
      });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
      expect(upsert.mock.calls[0]?.[0].create).toMatchObject({
        installationId: BigInt(888),
        userId: USER_ID,
      });
    });

    it('rejects an org installation that the code-verified user cannot access', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 999,
            account: { id: 3003, login: 'victim-org', type: 'Organization' },
          },
          userInstallations: [111],
        }),
      );
      const res = await callback({
        setup_action: 'install',
        installation_id: '999',
        code: 'good-code',
        state: await stateFor(USER_ID),
      });
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects an org installation when the code cannot be exchanged', async () => {
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 888,
            account: { id: 3003, login: 'my-org', type: 'Organization' },
          },
          userInstallations: [888],
          codeValid: false,
        }),
      );
      const res = await callback({
        setup_action: 'install',
        installation_id: '888',
        code: 'bad-code',
        state: await stateFor(USER_ID),
      });
      expect(location(res).searchParams.get('error')).toBe(
        'unverified_installation',
      );
      expect(upsert).not.toHaveBeenCalled();
    });

    it('refreshes an installation the user is already linked to (e.g. by the signed webhook)', async () => {
      findUnique.mockResolvedValue({ id: 'db-install-1' });
      vi.stubGlobal(
        'fetch',
        fakeGitHub({
          installation: {
            id: 888,
            account: { id: 3003, login: 'my-org', type: 'Organization' },
          },
        }),
      );
      const res = await callback({
        setup_action: 'update',
        installation_id: '888',
        state: await stateFor(USER_ID),
      });
      expect(location(res).searchParams.get('error')).toBeNull();
      expect(upsert).toHaveBeenCalledTimes(1);
    });
  });

  describe('binding state to the signed-in user', () => {
    it('rejects a state token when the browser is signed in as someone else', async () => {
      session.mockResolvedValue({ user: { id: 'someone-else' } });
      const fake = fakeGitHub({
        installation: {
          id: 888,
          account: { id: 3003, login: 'victim-org', type: 'Organization' },
        },
        userInstallations: [888],
      });
      vi.stubGlobal('fetch', fake);
      const res = await callback({
        setup_action: 'install',
        installation_id: '888',
        code: 'victims-code',
        state: await stateFor(USER_ID),
      });
      expect(location(res).searchParams.get('error')).toBe('session_mismatch');
      expect(fake).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects a state token when the browser is signed out', async () => {
      session.mockResolvedValue(null);
      const res = await callback({
        setup_action: 'install',
        installation_id: '777',
        state: await stateFor(USER_ID),
      });
      expect(location(res).searchParams.get('error')).toBe('session_mismatch');
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects an expired state token', async () => {
      const state = await new SignJWT({ userId: USER_ID })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
        .sign(new TextEncoder().encode('test-secret'));
      const res = await callback({
        setup_action: 'install',
        installation_id: '777',
        state,
      });
      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expect(upsert).not.toHaveBeenCalled();
    });

    it('rejects a state token without an expiry', async () => {
      const state = await new SignJWT({ userId: USER_ID })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt()
        .sign(new TextEncoder().encode('test-secret'));
      const res = await callback({
        setup_action: 'install',
        installation_id: '777',
        state,
      });
      expect(location(res).searchParams.get('error')).toBe('invalid_state');
      expect(upsert).not.toHaveBeenCalled();
    });
  });
});
