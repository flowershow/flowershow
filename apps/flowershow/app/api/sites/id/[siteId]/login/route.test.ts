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

import bcrypt from 'bcryptjs';
import prisma from '@/server/db';
import { POST } from './route';

const findUnique = prisma.site.findUnique as ReturnType<typeof vi.fn>;

const HASH = bcrypt.hashSync('correct horse', 4);

const site = (privacyMode: string) => ({
  id: 'site-1',
  privacyMode,
  accessPasswordHash: HASH,
  tokenVersion: 1,
  customDomain: null,
});

function post(init: { body?: BodyInit; headers?: Record<string, string> }) {
  return POST(
    new NextRequest('http://notes.test.localhost/api/sites/id/site-1/login', {
      method: 'POST',
      ...init,
    }),
    { params: Promise.resolve({ siteId: 'site-1' }) },
  );
}

function login(password: string) {
  const body = new FormData();
  body.set('password', password);
  return post({ body });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/sites/id/:siteId/login', () => {
  it('sets the visitor cookie for the right password on a PASSWORD site', async () => {
    findUnique.mockResolvedValue(site('PASSWORD'));
    const res = await login('correct horse');
    expect(res.status).toBe(200);
    expect(cookieSet).toHaveBeenCalledTimes(1);
  });

  it('400s on a MEMBERS site: there is no password to check', async () => {
    // Even a stale hash left on the row must not buy a visitor cookie.
    findUnique.mockResolvedValue(site('MEMBERS'));
    const res = await login('correct horse');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid site' });
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it('400s on a PUBLIC site and an unknown site', async () => {
    findUnique.mockResolvedValue(site('PUBLIC'));
    expect((await login('correct horse')).status).toBe(400);
    findUnique.mockResolvedValue(null);
    expect((await login('correct horse')).status).toBe(400);
    expect(cookieSet).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'a JSON body',
      init: {
        body: JSON.stringify({ password: 'correct horse' }),
        headers: { 'Content-Type': 'application/json' },
      },
    },
    { name: 'no body', init: {} },
  ])('400s on $name without looking up the site', async ({ init }) => {
    findUnique.mockResolvedValue(site('PASSWORD'));
    const res = await post(init);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid form data' });
    expect(findUnique).not.toHaveBeenCalled();
    expect(cookieSet).not.toHaveBeenCalled();
  });
});
