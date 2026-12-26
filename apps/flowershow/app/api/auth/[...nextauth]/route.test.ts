// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { nextAuth } = vi.hoisted(() => ({ nextAuth: vi.fn() }));
vi.mock('next-auth', () => ({ default: () => nextAuth }));
vi.mock('@/server/auth', () => ({ authOptions: {}, readerAuthOptions: {} }));
vi.mock('@/server/db', () => ({ default: {} }));

import { env } from '@/env.mjs';
import { GET } from './route';

const cloud = `http://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;
const context = {
  params: Promise.resolve({ nextauth: ['callback', 'email'] }),
};
const open = (callbackUrl: string) =>
  GET(
    new NextRequest(
      `${cloud}/api/auth/callback/email?token=secret&email=a%40b.c&callbackUrl=${encodeURIComponent(callbackUrl)}`,
    ),
    context,
  );

beforeEach(() => {
  vi.clearAllMocks();
});

describe('a failed email link', () => {
  // NEXTAUTH_URL can be another host than the cloud one, as it is locally.
  const failed = () => {
    const headers = new Headers({
      location: 'http://nextauth.test/api/auth/error?error=Verification',
    });
    headers.append('set-cookie', 'a=1');
    headers.append('set-cookie', 'b=2');
    return new Response(null, { status: 302, headers });
  };

  it('goes to the login page on the cloud host, with the address and cookies', async () => {
    nextAuth.mockResolvedValue(failed());
    const res = await open('/invite/t');
    expect(res.status).toBe(302);
    const login = new URL(res.headers.get('location')!);
    expect(`${login.origin}${login.pathname}`).toBe(`${cloud}/login`);
    expect(login.searchParams.get('callbackUrl')).toBe(`${cloud}/invite/t`);
    expect(login.href).not.toContain('secret');
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
  });

  it('is left alone when its address is not ours', async () => {
    const response = failed();
    nextAuth.mockResolvedValue(response);
    expect(await open('https://evil.com/')).toBe(response);
  });
});

it('a link that worked is left alone', async () => {
  const response = new Response(null, {
    status: 302,
    headers: { location: `${cloud}/invite/t` },
  });
  nextAuth.mockResolvedValue(response);
  expect(await open('/invite/t')).toBe(response);
});
