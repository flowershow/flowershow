// @vitest-environment node
import { jwtVerify } from 'jose';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: {
    NEXTAUTH_SECRET: 'test-secret',
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    GITHUB_APP_SLUG: 'flowershow-app',
  },
}));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));

import { getServerSession } from 'next-auth';
import { GET } from './route';

const session = getServerSession as ReturnType<typeof vi.fn>;

function start(params: Record<string, string> = {}) {
  const url = new URL('https://cloud.flowershow.app/api/github-app/install');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return GET(new NextRequest(url));
}

describe('GET /api/github-app/install', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.mockResolvedValue({ user: { id: 'user-1' } });
  });

  it('redirects to GitHub with a state whose nonce is set as a host-only cookie', async () => {
    const res = await start({ suggested_target_id: '42' });
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(
      'https://github.com/apps/flowershow-app/installations/new',
    );
    expect(location.searchParams.get('suggested_target_id')).toBe('42');

    const { payload } = await jwtVerify(
      location.searchParams.get('state') ?? '',
      new TextEncoder().encode('test-secret'),
    );
    expect(payload.userId).toBe('user-1');

    const cookie = res.cookies.get('__Host-fs_gh_install');
    expect(cookie?.value).toBe(payload.nonce);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.secure).toBe(true);
    expect(cookie?.path).toBe('/');
    expect(cookie?.domain).toBeUndefined();
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('drops a non-numeric suggested_target_id', async () => {
    const res = await start({ suggested_target_id: 'x&y' });
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.searchParams.get('suggested_target_id')).toBeNull();
  });

  it('sends a signed-out user to login and back, and sets no cookie', async () => {
    session.mockResolvedValue(null);
    const res = await start({ suggested_target_id: '42' });
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(
      'https://cloud.flowershow.app/login',
    );
    expect(location.searchParams.get('callbackUrl')).toBe(
      '/api/github-app/install?suggested_target_id=42',
    );
    expect(res.cookies.get('__Host-fs_gh_install')).toBeUndefined();
  });
});
