// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/server/db', () => ({
  default: { site: { findUnique: vi.fn() } },
}));

const cookieSet = vi.fn();
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ set: cookieSet })),
}));

import prisma from '@/server/db';
import { POST } from './route';

const findUnique = prisma.site.findUnique as ReturnType<typeof vi.fn>;
const HOST = 'notes-alice.test.localhost';

function logout(origin?: string) {
  return POST(
    new NextRequest(`http://${HOST}/api/sites/id/site-1/logout`, {
      method: 'POST',
      headers: { host: HOST, ...(origin ? { origin } : {}) },
    }),
    { params: Promise.resolve({ siteId: 'site-1' }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  findUnique.mockResolvedValue({ id: 'site-1', customDomain: null });
});

describe('POST /api/sites/id/:siteId/logout', () => {
  it('clears the visitor cookie for a same-origin request', async () => {
    const res = await logout(`http://${HOST}`);
    expect(res.status).toBe(200);
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'site_access_site-1', maxAge: 0 }),
    );
  });

  it('403s a cross-origin or Origin-less request and clears nothing', async () => {
    for (const origin of [
      'http://other-bob.test.localhost',
      'https://evil.example',
      undefined,
    ]) {
      const res = await logout(origin);
      expect([origin, res.status]).toEqual([origin, 403]);
    }
    expect(cookieSet).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
});
