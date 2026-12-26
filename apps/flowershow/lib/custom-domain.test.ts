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
  removeDomainFromVercelProject: vi.fn(),
  removeDomainAndVariantFromVercelProject: vi.fn(),
}));
vi.mock('@/server/db', () => {
  const db: any = {
    $executeRaw: vi.fn(),
    site: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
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
  removeDomainFromVercelProject,
} from '@/lib/domains';
import prisma from '@/server/db';
import {
  describeSiteDomain,
  releaseCustomDomain,
  removeCustomDomain,
  setCustomDomain,
} from './custom-domain';

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const LIVE = new Date('2026-01-01T00:00:00Z');

const site = (over: Record<string, unknown> = {}) => ({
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
  m(addDomainToVercel).mockResolvedValue({ name: 'x' });
  m(getConfigResponse).mockResolvedValue(null);
});

describe('setCustomDomain', () => {
  it('saves the domain in lowercase and adds it and its twin to Vercel', async () => {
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
    const [sql, key] = m(prisma.$executeRaw).mock.calls[0]!;
    expect(sql.join('?')).toContain('pg_advisory_xact_lock');
    expect(key).toBe('custom-domain:example.com');
    expect(m(prisma.$executeRaw).mock.invocationCallOrder[0]!).toBeLessThan(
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

  it('switching www to bare swaps the roles and keeps both on Vercel', async () => {
    // Vercel has example.com as a redirect and www.example.com as the site.
    const redirects: Record<string, string | null> = {
      'example.com': 'www.example.com',
      'www.example.com': null,
    };
    m(addDomainToVercel).mockImplementation(async (d: string, to?: string) => {
      if (d in redirects) return { error: { code: 'x', message: 'exists' } };
      redirects[d] = to ?? null;
      return { name: d };
    });
    m(getDomainResponse).mockImplementation(async (d: string) => ({
      name: d,
      redirect: redirects[d],
    }));
    m(removeDomainFromVercelProject).mockImplementation(async (d: string) => {
      delete redirects[d];
    });
    // After the write this site holds the pair, so nothing is released.
    m(prisma.site.findFirst).mockImplementation(async (a: any) =>
      a.where.id ? null : { id: 's1' },
    );

    const r = await setCustomDomain(
      site({ customDomain: 'www.example.com' }),
      'example.com',
    );
    expect(r.ok).toBe(true);
    expect(redirects).toEqual({
      'example.com': null,
      'www.example.com': 'example.com',
    });
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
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
  ])('restores the previous domain when Vercel %s', async (_, arrange) => {
    arrange();
    m(getDomainResponse).mockResolvedValue({ error: { code: 'not_found' } });
    const r = await setCustomDomain(
      site({ customDomain: 'old.com', customDomainLiveAt: LIVE }),
      'new.com',
    );
    expect(r).toMatchObject({ ok: false, code: 'domain_refused' });
    expect(prisma.site.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', customDomain: 'new.com' },
      data: { customDomain: 'old.com', customDomainLiveAt: LIVE },
    });
    expect(removeDomainAndVariantFromVercelProject).not.toHaveBeenCalled();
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
  it('clears the site, then releases the domain', async () => {
    await removeCustomDomain(site({ customDomain: 'example.com' }));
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
      'Vercel is down',
      () => m(checkDomain).mockRejectedValue(new Error('down')),
      'Try again',
    ],
  ])('reports an error when %s', async (_, arrange, text) => {
    arrange();
    const d = await describeSiteDomain(site({ customDomain: 'example.com' }));
    expect(d.status).toBe('error');
    expect(d.message).toContain(text);
  });
});
