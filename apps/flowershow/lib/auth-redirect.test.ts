import { describe, expect, it } from 'vitest';
import {
  failedEmailLinkLogin,
  resolveAuthRedirect,
  signedInLoginTarget,
} from './auth-redirect';

const baseUrl = 'https://cloud.flowershow.app';
const allowedHosts = [
  'flowershow.app',
  'cloud.flowershow.app',
  'my.flowershow.app',
];
const resolve = (url: string) =>
  resolveAuthRedirect({ url, baseUrl, allowedHosts });

describe('resolveAuthRedirect', () => {
  it('allows same-origin and relative URLs', () => {
    expect(resolve('https://cloud.flowershow.app/sites')).toBe(
      'https://cloud.flowershow.app/sites',
    );
    expect(resolve('/cli/verify?code=x')).toBe(
      'https://cloud.flowershow.app/cli/verify?code=x',
    );
  });

  it('allows the first-party hosts (claim flow returns to the apex)', () => {
    expect(resolve('https://flowershow.app/claim?siteId=s1')).toBe(
      'https://flowershow.app/claim?siteId=s1',
    );
    expect(resolve('https://my.flowershow.app/x')).toBe(
      'https://my.flowershow.app/x',
    );
  });

  it('rejects other subdomains of the home domain (user content hosts)', () => {
    expect(resolve('https://r2.flowershow.app/site/main/raw/x.svg')).toBe(
      baseUrl,
    );
    expect(resolve('https://evil.flowershow.app/')).toBe(baseUrl);
  });

  it('rejects foreign and look-alike hosts', () => {
    expect(resolve('https://evil.com/')).toBe(baseUrl);
    expect(resolve('https://flowershow.app.evil.com/')).toBe(baseUrl);
    expect(resolve('//evil.com/x')).toBe(baseUrl);
  });

  it('rejects non-http(s) schemes on an allowed host', () => {
    expect(resolve('javascript://flowershow.app/%0aalert(1)')).toBe(baseUrl);
  });

  it('matches hosts including the port', () => {
    expect(
      resolveAuthRedirect({
        url: 'http://flowershow.local:3000/claim',
        baseUrl: 'http://cloud.flowershow.local:3000',
        allowedHosts: ['flowershow.local:3000'],
      }),
    ).toBe('http://flowershow.local:3000/claim');
  });
});

const SITE_SIGN_IN =
  '/api/sites/id/s1/owner/authorize?return=%2Fdocs&state=abc';

describe('failedEmailLinkLogin', () => {
  const FAILED = `${baseUrl}/api/auth/error?error=Verification`;
  const failed = (
    callbackUrl: string | null,
    location: string = FAILED,
    path = '/api/auth/callback/email',
  ) => {
    const link = new URL(path, baseUrl);
    link.searchParams.set('token', 'secret-token');
    link.searchParams.set('email', 'sam@example.com');
    if (callbackUrl) link.searchParams.set('callbackUrl', callbackUrl);
    return failedEmailLinkLogin({
      requestUrl: link.href,
      location,
      baseUrl,
      allowedHosts,
    });
  };

  it('keeps the address the link was for, and nothing else from the link', () => {
    for (const wanted of [SITE_SIGN_IN, `${baseUrl}${SITE_SIGN_IN}`]) {
      const login = new URL(failed(wanted)!);
      expect(`${login.origin}${login.pathname}`).toBe(`${baseUrl}/login`);
      expect(Object.fromEntries(login.searchParams)).toEqual({
        error: 'Verification',
        callbackUrl: `${baseUrl}${SITE_SIGN_IN}`,
      });
    }
  });

  it('leaves other results and other providers alone', () => {
    expect(failed(SITE_SIGN_IN, `${baseUrl}${SITE_SIGN_IN}`)).toBeNull();
    expect(
      failed(SITE_SIGN_IN, `${baseUrl}/api/auth/error?error=AccessDenied`),
    ).toBeNull();
    expect(
      failed(SITE_SIGN_IN, FAILED, '/api/auth/callback/google'),
    ).toBeNull();
  });

  it('drops a missing or foreign address', () => {
    expect(failed(null)).toBeNull();
    expect(failed('https://evil.com/')).toBeNull();
    expect(failed('//evil.com/x')).toBeNull();
    expect(failed('https://r2.flowershow.app/x')).toBeNull();
  });
});

describe('signedInLoginTarget', () => {
  const target = (params: Record<string, string>) =>
    signedInLoginTarget({
      params: new URLSearchParams(params),
      baseUrl,
      allowedHosts,
    });

  it('sends a used or expired link on to the address it was for', () => {
    expect(target({ error: 'Verification', callbackUrl: SITE_SIGN_IN })).toBe(
      `${baseUrl}${SITE_SIGN_IN}`,
    );
  });

  it('goes home otherwise, so a page that sends people to /login cannot loop', () => {
    expect(target({})).toBe(`${baseUrl}/`);
    expect(target({ callbackUrl: '/invite/t' })).toBe(`${baseUrl}/`);
    expect(target({ error: 'Verification' })).toBe(`${baseUrl}/`);
  });

  it('never leaves our own hosts', () => {
    for (const callbackUrl of [
      'https://evil.com/',
      '//evil.com',
      '/\\evil.com',
    ]) {
      expect(target({ error: 'Verification', callbackUrl })).toBe(
        `${baseUrl}/`,
      );
    }
  });
});
