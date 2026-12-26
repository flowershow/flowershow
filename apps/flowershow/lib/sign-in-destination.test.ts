// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock('@/server/db', () => ({ default: { site: { findUnique } } }));

import { env } from '@/env.mjs';
import {
  parseSignInDestination,
  requestCallbackUrl,
  signInDestination,
} from './sign-in-destination';

const SITE = '/api/sites/id/site-1/owner/authorize?return=%2F';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('parseSignInDestination', () => {
  it('knows a site sign-in and an invite, relative or absolute', () => {
    for (const base of ['', 'https://cloud.flowershow.app']) {
      expect(parseSignInDestination(`${base}${SITE}&host=a.com`)).toEqual({
        kind: 'site',
        siteId: 'site-1',
        host: 'a.com',
      });
      expect(parseSignInDestination(`${base}/invite/tok`)).toEqual({
        kind: 'invite',
      });
    }
  });

  it('is null for publishing destinations and junk', () => {
    for (const url of [
      null,
      '',
      '/',
      '/new',
      '/cli/verify?code=x',
      '/oauth/consent?req=/invite/x',
      '/api/sites/id/a/b/owner/authorize',
      '/api/sites/id/%/owner/authorize',
      'http://',
    ]) {
      expect(parseSignInDestination(url), String(url)).toBeNull();
    }
  });
});

describe('requestCallbackUrl', () => {
  const request = (url: string, cookie?: string) =>
    new NextRequest(`http://cloud.test${url}`, {
      headers: cookie ? { cookie } : {},
    });

  it('reads the email link, else the cookie NextAuth keeps for OAuth', () => {
    const cookie = `next-auth.callback-url=${encodeURIComponent('/invite/t')}`;
    expect(
      requestCallbackUrl(request('/api/auth/callback/google', cookie)),
    ).toBe('/invite/t');
    expect(
      requestCallbackUrl(
        request('/api/auth/callback/google', `__Secure-${cookie}`),
      ),
    ).toBe('/invite/t');
    expect(
      requestCallbackUrl(
        request('/api/auth/callback/email?callbackUrl=%2Fnew', cookie),
      ),
    ).toBe('/new');
    expect(requestCallbackUrl(request('/api/auth/callback/google'))).toBeNull();
  });
});

describe('signInDestination', () => {
  const subdomainHost = `notes.${env.NEXT_PUBLIC_SITE_DOMAIN}`;
  const site = (live: boolean) => ({
    subdomain: 'notes',
    customDomain: 'notes.example.com',
    customDomainLiveAt: live ? new Date() : null,
  });

  it('names the host sign-in started on when it is the site’s own', async () => {
    findUnique.mockResolvedValue(site(true));
    expect(await signInDestination(`${SITE}&host=notes.example.com`)).toEqual({
      kind: 'site',
      host: 'notes.example.com',
    });
    expect(await signInDestination(`${SITE}&host=${subdomainHost}`)).toEqual({
      kind: 'site',
      host: subdomainHost,
    });
  });

  it('never shows a host from the URL that is not the site’s', async () => {
    findUnique.mockResolvedValue(site(false));
    for (const host of ['mybank.com', 'notes.example.com']) {
      expect(await signInDestination(`${SITE}&host=${host}`)).toEqual({
        kind: 'site',
        host: subdomainHost,
      });
    }
  });

  it('falls back to the plain page: unknown site, failed lookup, other pages', async () => {
    findUnique.mockResolvedValueOnce(null);
    expect(await signInDestination(SITE)).toBeNull();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    findUnique.mockRejectedValueOnce(new Error('db down'));
    expect(await signInDestination(SITE)).toBeNull();
    log.mockRestore();
    findUnique.mockClear();
    expect(await signInDestination('/new')).toBeNull();
    expect(await signInDestination('/invite/t')).toEqual({ kind: 'invite' });
    expect(findUnique).not.toHaveBeenCalled();
  });
});
