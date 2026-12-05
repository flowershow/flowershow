import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({
  env: {
    NEXTAUTH_SECRET: 'test-secret',
    NEXT_PUBLIC_CLOUD_DOMAIN: 'cloud.flowershow.app',
    NEXT_PUBLIC_VERCEL_ENV: 'production',
    GITHUB_APP_ID: '1',
    GITHUB_APP_PRIVATE_KEY: '',
  },
}));
vi.mock('@/server/db', () => ({
  default: {
    gitHubInstallation: { findUnique: vi.fn(), upsert: vi.fn() },
    gitHubInstallationRepository: { deleteMany: vi.fn(), createMany: vi.fn() },
  },
}));
vi.mock('@/lib/github', () => ({ getInstallationToken: vi.fn() }));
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

import prisma from '@/server/db';
import { GET } from './route';

const upsert = prisma.gitHubInstallation.upsert as ReturnType<typeof vi.fn>;

function callback(params: Record<string, string>) {
  const url = new URL('https://cloud.flowershow.app/api/github-app/callback');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return GET(new Request(url));
}

describe('GET /api/github-app/callback', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchSpy);
  });

  it('sends a non-owner install request to the "request sent" page without touching GitHub or the DB', async () => {
    // GitHub redirects here with setup_action=request and NO installation_id
    // when an org member who is not an owner requests the app.
    const res = await callback({ setup_action: 'request', state: 'whatever' });

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.pathname).toBe('/api/github-app/callback-success');
    expect(location.searchParams.get('setup_action')).toBe('request');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('handles a request redirect that carries no state', async () => {
    const res = await callback({ setup_action: 'request' });
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.pathname).toBe('/api/github-app/callback-success');
    expect(location.searchParams.get('setup_action')).toBe('request');
  });

  it('still rejects an install callback with no installation_id', async () => {
    const res = await callback({ setup_action: 'install', state: 'x' });
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('missing_installation_id');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('still rejects an install callback with an invalid state', async () => {
    const res = await callback({
      setup_action: 'install',
      installation_id: '123',
      state: 'not-a-jwt',
    });
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('invalid_state');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});
