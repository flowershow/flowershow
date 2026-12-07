import { describe, expect, it } from 'vitest';
import { safeReturnPath } from './safe-return-path';

describe('safeReturnPath (open-redirect guard)', () => {
  it.each([
    ['/notes/draft', '/notes/draft'],
    ['/notes/draft?x=1#h', '/notes/draft?x=1#h'],
    ['/a/../b', '/b'],
  ])('keeps the relative path %s', (raw, expected) => {
    expect(safeReturnPath(raw)).toBe(expected);
  });

  it.each([
    'https://evil.com',
    '//evil.com',
    '//evil.com/path',
    '/\\evil.com',
    '\\\\evil.com',
    '/\tevil.com',
    'javascript:alert(1)',
    'evil.com',
    ' /x',
    '/%0d%0aSet-Cookie:x',
    '',
    null,
    undefined,
    `/${'a'.repeat(3000)}`,
    '/_flowershow/owner/signin?return=/x',
    '/_flowershow/site/signin',
    // Dot segments that resolve to a protocol-relative `//evil.com`.
    '/.//evil.com',
    '/x/..//evil.com',
    '/%2e%2e//evil.com',
    '/././/evil.com/path?x=1',
    '/\\evil.com',
  ])('rejects %s', (raw) => {
    const result = safeReturnPath(raw as string | null | undefined);
    // Whatever comes back must be a single-slash relative path on this host.
    expect(result.startsWith('/')).toBe(true);
    expect(result.startsWith('//')).toBe(false);
    expect(new URL(result, 'https://site.example').host).toBe('site.example');
    if (raw !== '/%0d%0aSet-Cookie:x') expect(result).toBe('/');
  });

  it('never bounces into /_login', () => {
    expect(safeReturnPath('/_login?returnTo=/x')).toBe('/');
    expect(safeReturnPath('/_login')).toBe('/');
    expect(safeReturnPath('/_login/')).toBe('/');
    // A page whose name merely starts with "_login" is still a page.
    expect(safeReturnPath('/_logins')).toBe('/_logins');
  });

  it('keeps encoded CRLF encoded (no header injection)', () => {
    expect(safeReturnPath('/%0d%0aSet-Cookie:x')).not.toMatch(/[\r\n]/);
  });
});

describe('safeReturnPath (sign-in page cases)', () => {
  it('rejects absolute and protocol-relative URLs', () => {
    expect(safeReturnPath('https://evil.example/x')).toBe('/');
    expect(safeReturnPath('//evil.example/x')).toBe('/');
    expect(safeReturnPath('/\\evil.example')).toBe('/');
  });
  it('keeps a same-site path with query and hash', () => {
    expect(safeReturnPath('/docs/a?x=1#y')).toBe('/docs/a?x=1#y');
  });
  it('never bounces into either handshake prefix', () => {
    expect(safeReturnPath('/_flowershow/owner/callback')).toBe('/');
    expect(safeReturnPath('/_flowershow/site/signin')).toBe('/');
  });
});
