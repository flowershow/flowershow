// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { env } = vi.hoisted(() => ({
  env: {
    NEXT_PUBLIC_VERCEL_ENV: 'production' as string,
    NEXT_PUBLIC_SITE_DOMAIN: 'flowershow.me',
    NEXT_PUBLIC_HOME_DOMAIN: 'flowershow.app',
    NEXT_PUBLIC_DNS_DOMAIN: 'flowershow.app',
  },
}));
vi.mock('@/env.mjs', () => ({ env }));
vi.mock('@/lib/otel-logger', () => ({
  log: vi.fn(),
  SeverityNumber: { INFO: 9, WARN: 13, ERROR: 17 },
}));
vi.mock('@/lib/domains', async (orig) => ({
  ...(await orig<typeof import('@/lib/domains')>()),
  addDomainToVercel: vi.fn(),
  checkDomain: vi.fn(),
  getConfigResponse: vi.fn(),
  getDomainResponse: vi.fn(),
  setDomainRedirect: vi.fn(),
  removeDomainAndVariantFromVercelProject: vi.fn(),
}));
vi.mock('@/server/db', () => {
  const db: any = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    site: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  };
  db.$transaction = vi.fn((fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import {
  addDomainToVercel,
  checkDomain,
  getConfigResponse,
  getDomainResponse,
  removeDomainAndVariantFromVercelProject,
  setDomainRedirect,
} from '@/lib/domains';
import { log } from '@/lib/otel-logger';
import prisma from '@/server/db';
import {
  describeSiteDomain,
  releaseCustomDomain,
  removeCustomDomain,
  setCustomDomain,
} from './custom-domain';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const LIVE = new Date('2026-01-01T00:00:00Z');

/** A site as the caller read it, which is also what the database holds. */
const site = (over: Record<string, unknown> = {}) => {
  const row = siteRow(over);
  m(prisma.site.findUnique).mockResolvedValue(row);
  return row;
};
const siteRow = (over: Record<string, unknown> = {}) => ({
  id: 's1',
  plan: 'PREMIUM' as const,
  subdomain: 'docs-alice',
  customDomain: null as string | null,
  customDomainLiveAt: null as Date | null,
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  env.NEXT_PUBLIC_VERCEL_ENV = 'production';
  m(prisma.$transaction).mockImplementation((fn: any) => fn(prisma));
  m(prisma.site.findFirst).mockResolvedValue(null);
  m(prisma.$executeRaw).mockResolvedValue(1);
  m(prisma.$queryRaw).mockResolvedValue([{ locked: true }]);
  m(addDomainToVercel).mockResolvedValue({ name: 'x' });
  m(getConfigResponse).mockResolvedValue(null);
  m(removeDomainAndVariantFromVercelProject).mockResolvedValue([]);
});

describe('setCustomDomain', () => {
  it.each([
    ['the site', () => m(prisma.$executeRaw).mockResolvedValue(0)],
    [
      'the pair',
      () => m(prisma.$queryRaw).mockResolvedValue([{ locked: false }]),
    ],
  ])('does not queue behind another change of %s', async (_, arrange) => {
    arrange();
    expect(await setCustomDomain(site(), 'example.com')).toMatchObject({
      code: 'domain_busy',
    });
    expect(addDomainToVercel).not.toHaveBeenCalled();
    expect(prisma.site.update).not.toHaveBeenCalled();
  });

  it('saves the domain in lowercase and adds it and its twin to Vercel', async () => {
    m(prisma.site.findFirst)
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: 's1' });
    const r = await setCustomDomain(site(), ' Docs.Example.com. ');
    expect(r).toEqual({
      ok: true,
      domain: 'docs.example.com',
      previousDomain: null,
    });
    expect(m(prisma.site.update).mock.calls[0]![0].data).toEqual({
      customDomain: 'docs.example.com',
      customDomainLiveAt: null,
    });
    expect(m(addDomainToVercel).mock.calls).toEqual([
      ['docs.example.com', undefined],
      ['www.docs.example.com', 'docs.example.com'],
    ]);
  });

  it('takes the pair lock before checking who holds the domain', async () => {
    await setCustomDomain(site(), 'www.example.com');
    const [row] = m(prisma.$executeRaw).mock.calls;
    const [pair] = m(prisma.$queryRaw).mock.calls;
    expect(row![0].join('?')).toContain('FOR NO KEY UPDATE SKIP LOCKED');
    expect(row![1]).toBe('s1');
    expect(pair![0].join('?')).toContain('pg_try_advisory_xact_lock');
    expect(pair![1]).toBe('custom-domain:example.com');
    expect(m(prisma.$queryRaw).mock.invocationCallOrder[0]!).toBeLessThan(
      m(prisma.site.findFirst).mock.invocationCallOrder[0]!,
    );
  });

  it('refuses a domain, or a twin, that another site holds', async () => {
    m(prisma.site.findFirst).mockResolvedValue({ id: 'other' });
    const r = await setCustomDomain(site(), 'www.example.com');
    expect(r).toMatchObject({ ok: false, code: 'domain_in_use' });
    expect(m(prisma.site.findFirst).mock.calls[0]![0].where).toEqual({
      id: { not: 's1' },
      OR: ['www.example.com', 'example.com'].map((equals) => ({
        customDomain: { equals, mode: 'insensitive' },
      })),
    });
    expect(prisma.site.update).not.toHaveBeenCalled();
    expect(addDomainToVercel).not.toHaveBeenCalled();
  });

  it.each([
    ['a Free site', { plan: 'FREE' }, 'example.com', 'premium_required'],
    ['a URL', {}, 'https://example.com/', 'invalid_domain'],
    ['no dot', {}, 'example', 'invalid_domain'],
    ['one of our domains', {}, 'a.flowershow.me', 'invalid_domain'],
    ['localhost in production', {}, 'a.localhost:3000', 'invalid_domain'],
  ])('refuses %s', async (_, over, domain, code) => {
    expect(await setCustomDomain(site(over) as any, domain)).toMatchObject({
      ok: false,
      code,
    });
    expect(prisma.site.update).not.toHaveBeenCalled();
  });

  it('keeps the domain live when set again, unless asked to reset', async () => {
    const live = site({
      customDomain: 'example.com',
      customDomainLiveAt: LIVE,
    });
    await setCustomDomain(live, 'example.com');
    await setCustomDomain(live, 'example.com', { resetLive: true });
    expect(
      m(prisma.site.update).mock.calls.map((c) => c[0].data.customDomainLiveAt),
    ).toEqual([LIVE, null]);
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
  });

  it('releases the previous domain', async () => {
    await setCustomDomain(site({ customDomain: 'old.com' }), 'new.com');
    expect(m(removeDomainAndVariantFromVercelProject).mock.calls).toEqual([
      ['old.com'],
    ]);
  });

  describe('switching www to bare', () => {
    /** Vercel with www.example.com serving and example.com redirecting. */
    const vercel = (patch: (d: string) => boolean = () => true) => {
      const redirects: Record<string, string | null> = {
        'example.com': 'www.example.com',
        'www.example.com': null,
      };
      m(addDomainToVercel).mockResolvedValue({
        error: { code: 'domain_already_in_use', message: 'exists' },
      });
      m(getDomainResponse).mockImplementation(async (d: string) => ({
        name: d,
        redirect: redirects[d],
      }));
      m(setDomainRedirect).mockImplementation(
        async (d: string, to: string | null) => {
          if (!patch(d)) return { error: { code: 'x', message: 'x' } };
          redirects[d] = to;
          return { name: d };
        },
      );
      // After the write this site holds the pair, so nothing is released.
      m(prisma.site.findFirst).mockImplementation(async (a: any) =>
        a.where.id?.not ? null : { id: 's1' },
      );
      return redirects;
    };
    const change = () =>
      setCustomDomain(site({ customDomain: 'www.example.com' }), 'example.com');

    it('swaps the roles in place and never removes a name', async () => {
      const redirects = vercel();
      expect((await change()).ok).toBe(true);
      expect(redirects).toEqual({
        'example.com': null,
        'www.example.com': 'example.com',
      });
      expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
    });

    it('changes nothing when the main name is refused', async () => {
      const redirects = vercel(() => false);
      expect(await change()).toMatchObject({ code: 'domain_refused' });
      expect(redirects).toEqual({
        'example.com': 'www.example.com',
        'www.example.com': null,
      });
      expect(prisma.site.update).not.toHaveBeenCalled();
    });

    it('keeps the old name serving when the change is not saved', async () => {
      const redirects = vercel();
      m(prisma.site.update).mockRejectedValue({ code: 'P2028' });
      expect(await change()).toMatchObject({ code: 'domain_refused' });
      expect(redirects['www.example.com']).toBeNull();
    });

    it('keeps both names serving when only the redirect is refused', async () => {
      const redirects = vercel((d) => d === 'example.com');
      expect((await change()).ok).toBe(true);
      expect(redirects).toEqual({
        'example.com': null,
        'www.example.com': null,
      });
    });
  });

  it.each([
    [
      'refuses it',
      () =>
        m(addDomainToVercel).mockResolvedValue({
          error: { code: 'forbidden', message: 'no' },
        }),
    ],
    [
      'cannot be reached',
      () => m(addDomainToVercel).mockRejectedValue(new Error('down')),
    ],
  ])('never gives up the old domain when Vercel %s', async (_, arrange) => {
    arrange();
    m(getDomainResponse).mockResolvedValue({ error: { code: 'not_found' } });
    const r = await setCustomDomain(
      site({ customDomain: 'old.com', customDomainLiveAt: LIVE }),
      'new.com',
    );
    expect(r).toMatchObject({ ok: false, code: 'domain_refused' });
    expect(prisma.site.update).not.toHaveBeenCalled();
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
  });

  it('works from what is saved now, not from a stale copy', async () => {
    const stale = siteRow({ customDomain: 'old.com' });
    site({ customDomain: 'newer.com' });
    await setCustomDomain(stale, 'new.com');
    expect(m(removeDomainAndVariantFromVercelProject).mock.calls).toEqual([
      ['newer.com'],
    ]);

    m(prisma.site.update).mockClear();
    site({ plan: 'FREE' });
    expect(await setCustomDomain(siteRow(), 'new.com')).toMatchObject({
      code: 'premium_required',
    });
    expect(prisma.site.update).not.toHaveBeenCalled();
  });

  it('reports running out of time, and lets other errors through', async () => {
    m(prisma.$transaction).mockRejectedValueOnce({ code: 'P2028' });
    expect(await setCustomDomain(site(), 'new.com')).toMatchObject({
      code: 'domain_refused',
    });
    m(prisma.$transaction).mockRejectedValueOnce(new Error('db down'));
    await expect(setCustomDomain(site(), 'new.com')).rejects.toThrow('db down');
  });

  it('succeeds when only the twin is refused', async () => {
    m(addDomainToVercel).mockImplementation(async (_: string, to?: string) =>
      to ? { error: { code: 'x', message: 'x' } } : { name: 'x' },
    );
    m(getDomainResponse).mockResolvedValue({ error: { code: 'not_found' } });
    expect((await setCustomDomain(site(), 'example.com')).ok).toBe(true);
  });

  it('only touches the database outside production', async () => {
    env.NEXT_PUBLIC_VERCEL_ENV = 'preview';
    expect((await setCustomDomain(site(), 'a.localhost:3000')).ok).toBe(true);
    expect(addDomainToVercel).not.toHaveBeenCalled();
  });
});

describe('removing a domain', () => {
  it('clears the site, then releases the domain it had by then', async () => {
    const stale = siteRow({ customDomain: 'old.com' });
    site({ customDomain: 'example.com' });
    await removeCustomDomain(stale);
    expect(m(prisma.site.update).mock.calls[0]![0].data).toEqual({
      customDomain: null,
      customDomainLiveAt: null,
    });
    expect(removeDomainAndVariantFromVercelProject).toHaveBeenCalledWith(
      'example.com',
    );
  });

  it('leaves Vercel alone while a site holds the domain or its twin', async () => {
    m(prisma.site.findFirst).mockResolvedValue({ id: 'other' });
    await releaseCustomDomain('Example.com');
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
  });

  it('does not fail when Vercel does', async () => {
    m(removeDomainAndVariantFromVercelProject).mockRejectedValue(
      new Error('down'),
    );
    await removeCustomDomain(site({ customDomain: 'example.com' }));
    expect(log).toHaveBeenCalledWith(
      'Vercel domain removal failed',
      17,
      expect.objectContaining({ domain: 'example.com', error: 'down' }),
    );
  });
});

// Shapes from the public /api/domain/:domain/verify route in production.
const RECOMMENDED = {
  recommendedIPv4: [
    { rank: 1, value: ['216.150.1.1', '216.150.16.1'] },
    { rank: 2, value: ['76.76.21.21'] },
  ],
  recommendedCNAME: [
    { rank: 1, value: '384ef6fb3ff3c95f.vercel-dns-016.com.' },
    { rank: 2, value: 'cname.vercel-dns.com.' },
  ],
};
const config = (over: Record<string, unknown> = {}) => ({
  configuredBy: null,
  misconfigured: true,
  aValues: [],
  cnames: [],
  ...RECOMMENDED,
  ...over,
});

describe('describeSiteDomain', () => {
  const check = (domain: string, apex: string, over: any = {}) =>
    m(checkDomain).mockResolvedValue({
      verified: true,
      domainJson: { name: domain, apexName: apex, verified: true },
      configJson: config(),
      ...over,
    });

  it('reports none without asking Vercel', async () => {
    expect(await describeSiteDomain(site())).toMatchObject({
      domain: null,
      status: 'none',
      url: 'https://docs-alice.flowershow.me',
      records: [],
    });
    expect(checkDomain).not.toHaveBeenCalled();
  });

  it('gives a subdomain its one CNAME record', async () => {
    check('docs.example.com', 'example.com');
    const d = await describeSiteDomain(
      site({ customDomain: 'docs.example.com' }),
    );
    expect(d).toMatchObject({
      status: 'pending_dns',
      verified: true,
      dnsConfigured: false,
      url: 'https://docs-alice.flowershow.me',
    });
    expect(d.records).toEqual([
      {
        type: 'CNAME',
        name: 'docs',
        host: 'docs.example.com',
        value: '384ef6fb3ff3c95f.vercel-dns-016.com.',
        purpose: 'routing',
        required: true,
      },
    ]);
  });

  it('gives a bare domain an A record and an optional www record', async () => {
    m(getConfigResponse).mockResolvedValue({ misconfigured: true });
    check('example.co.uk', 'example.co.uk');
    const d = await describeSiteDomain(site({ customDomain: 'example.co.uk' }));
    expect(d.records.map((r) => [r.type, r.name, r.value, r.required])).toEqual(
      [
        ['A', '@', '216.150.1.1', true],
        ['CNAME', 'www', 'cname.flowershow.app.', false],
      ],
    );
  });

  it('lists the TXT record together with the routing record', async () => {
    check('docs.example.com', 'example.com', {
      verified: false,
      domainJson: {
        name: 'docs.example.com',
        apexName: 'example.com',
        verified: false,
        verification: [
          {
            type: 'TXT',
            domain: '_vercel.example.com',
            value: 'vc-domain-verify=docs.example.com,abc',
            reason: 'pending_domain_verification',
          },
        ],
      },
    });
    const d = await describeSiteDomain(
      site({ customDomain: 'docs.example.com' }),
    );
    expect(d.status).toBe('pending_verification');
    expect(d.records.map((r) => [r.type, r.name, r.purpose])).toEqual([
      ['TXT', '_vercel', 'ownership'],
      ['CNAME', 'docs', 'routing'],
    ]);
  });

  it('is active once DNS points at us, and uses the domain as url once live', async () => {
    check('example.com', 'example.com', {
      configJson: config({ misconfigured: false }),
    });
    const waiting = await describeSiteDomain(
      site({ customDomain: 'example.com' }),
    );
    expect(waiting).toMatchObject({
      status: 'active',
      live: false,
      url: 'https://docs-alice.flowershow.me',
    });
    const live = await describeSiteDomain(
      site({ customDomain: 'example.com', customDomainLiveAt: LIVE }),
    );
    expect(live).toMatchObject({
      status: 'active',
      live: true,
      url: 'https://example.com',
    });
  });

  it('behind a proxy: active when live, and says how to get there before that', async () => {
    check('example.com', 'example.com', {
      configJson: config({ aValues: ['172.67.217.170', '104.21.62.11'] }),
    });
    const before = await describeSiteDomain(
      site({ customDomain: 'example.com' }),
    );
    expect(before.status).toBe('pending_dns');
    expect(before.message).toContain('open https://example.com once');
    const live = await describeSiteDomain(
      site({ customDomain: 'example.com', customDomainLiveAt: LIVE }),
    );
    expect(live).toMatchObject({ status: 'active', dnsConfigured: false });
  });

  it('is not active when a live domain stops resolving', async () => {
    check('example.com', 'example.com');
    const d = await describeSiteDomain(
      site({ customDomain: 'example.com', customDomainLiveAt: LIVE }),
    );
    expect(d.status).toBe('pending_dns');
  });

  it.each([
    [
      'not on Vercel',
      () =>
        m(checkDomain).mockResolvedValue({
          verified: false,
          domainJson: { error: { code: 'not_found' } },
          configJson: config(),
        }),
      'Set it again',
    ],
    [
      'only the DNS lookup is refused',
      () =>
        check('example.com', 'example.com', {
          configJson: { error: { code: 'rate_limited', message: 'x' } },
        }),
      'Try again',
    ],
    [
      'Vercel is down',
      () => m(checkDomain).mockRejectedValue(new Error('down')),
      'Try again',
    ],
  ])('reports an error when %s', async (_, arrange, text) => {
    arrange();
    const d = await describeSiteDomain(site({ customDomain: 'example.com' }));
    expect(d.status).toBe('error');
    expect(d.records).toEqual([]);
    expect(d.message).toContain(text);
  });
});
