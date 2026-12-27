import { afterEach, describe, expect, it, vi } from 'vitest';

// isReservedDomain derives the blocked domains from these two config values
// (SITE_DOMAIN = where user subdomains live, HOME_DOMAIN = marketing/docs).
vi.mock('@/env.mjs', () => ({
  env: {
    NEXT_PUBLIC_SITE_DOMAIN: 'flowershow.me',
    NEXT_PUBLIC_HOME_DOMAIN: 'flowershow.app',
  },
}));

// Must import AFTER mocking
const { isReservedDomain, removeDomainAndVariantFromVercelProject } =
  await import('./domains');

describe('isReservedDomain', () => {
  it.each([
    'flowershow.me', // SITE_DOMAIN apex
    'tom.flowershow.me', // subdomain of SITE_DOMAIN
    'my.site.flowershow.me', // deep subdomain of SITE_DOMAIN
    'flowershow.app', // HOME_DOMAIN apex
    'docs.flowershow.me', // subdomain of HOME_DOMAIN
    'FlowerShow.ME', // case-insensitive
    'tom.flowershow.me.', // trailing dot (FQDN)
  ])('rejects our own domain: %s', (domain) => {
    expect(isReservedDomain(domain)).toBe(true);
  });

  it.each([
    'example.com',
    'tom.dev',
    'flowershow.org', // a different TLD we don't operate
    'flowershow.site', // not one of the configured base domains
    'flowershow.example.com', // flowershow is a subdomain label, not ours
    'notflowershow.me', // not the SITE_DOMAIN apex
    'myflowershow.com',
  ])('allows a domain the user owns: %s', (domain) => {
    expect(isReservedDomain(domain)).toBe(false);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('removeDomainAndVariantFromVercelProject', () => {
  const names = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.map(([url]) => new URL(url).pathname.split('/').pop());

  it.each([
    ['www redirects to the domain', 'example.com', 'www.example.com', 2],
    ['bare redirects to the domain', 'www.example.com', 'example.com', 2],
    ['the domain redirects to www', 'example.com', 'example.com', 3],
  ])('removes both names when %s', async (_n, domain, redirecting, calls) => {
    // Like Vercel: a name stays while the other one redirects to it.
    const attached = new Set(['example.com', 'www.example.com']);
    let running = 0;
    const fetch = vi.fn(async (url: string) => {
      expect(++running).toBe(1);
      const name = new URL(url).pathname.split('/').pop()!;
      const refused = name !== redirecting && attached.has(redirecting);
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (!refused) attached.delete(name);
      running--;
      return {
        json: async () => (refused ? { error: { code: 'refused' } } : {}),
      };
    });
    vi.stubGlobal('fetch', fetch);
    const results = await removeDomainAndVariantFromVercelProject(domain);
    expect([...attached]).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(results.some((r) => r.error)).toBe(false);
  });

  it('still tries the domain when the twin fails, then reports it', async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ json: async () => ({}) });
    vi.stubGlobal('fetch', fetch);
    await expect(
      removeDomainAndVariantFromVercelProject('example.com'),
    ).rejects.toThrow('network');
    expect(names(fetch)).toEqual(['www.example.com', 'example.com']);
  });
});
