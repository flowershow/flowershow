// @vitest-environment node
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/server/auth', () => ({ authOptions: {} }));
// In-memory SiteOwnerCode table, for the tests that run the real code module.
const codeRows = vi.hoisted(() => new Map<string, Record<string, unknown>>());
// In-memory users, invites and members, for authorize's reader-invite accept.
const inviteDb = vi.hoisted(() => ({
  users: new Map<string, Record<string, any>>(),
  invites: [] as Record<string, any>[],
  members: [] as Record<string, any>[],
}));
vi.mock('@/lib/server-posthog', () => ({
  default: () => ({ capture: vi.fn(), shutdown: vi.fn(async () => {}) }),
}));
vi.mock('@/lib/transactional-email', () => ({
  sendTransactionalEmail: vi.fn(),
}));
vi.mock('@/server/db', async () => {
  const { Prisma } = await import('@prisma/client');
  const db: any = {
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(db)),
    user: {
      findUnique: vi.fn(
        async ({ where }) => inviteDb.users.get(where.id) ?? null,
      ),
    },
    siteInvite: {
      findFirst: vi.fn(
        async ({ where }) =>
          inviteDb.invites.find(
            (i) =>
              i.siteId === where.siteId &&
              i.email === where.email &&
              i.expiresAt > where.expiresAt.gt &&
              where.role.in.includes(i.role),
          ) ?? null,
      ),
      findUnique: vi.fn(
        async ({ where }) =>
          inviteDb.invites.find((i) => i.id === where.id) ?? null,
      ),
      delete: vi.fn(async ({ where }) => {
        inviteDb.invites = inviteDb.invites.filter((i) => i.id !== where.id);
      }),
    },
    siteMember: {
      findUnique: vi.fn(
        async ({ where: { siteId_userId: k } }) =>
          inviteDb.members.find(
            (m) => m.siteId === k.siteId && m.userId === k.userId,
          ) ?? null,
      ),
      count: vi.fn(async () => inviteDb.members.length),
      create: vi.fn(async ({ data }) => void inviteDb.members.push(data)),
    },
    site: { findUnique: vi.fn() },
    siteOwnerCode: {
      create: vi.fn(async ({ data }) => void codeRows.set(data.codeHash, data)),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      delete: vi.fn(async ({ where }) => {
        const row = codeRows.get(where.codeHash);
        if (!row)
          throw new Prisma.PrismaClientKnownRequestError('not found', {
            code: 'P2025',
            clientVersion: 'test',
          });
        codeRows.delete(where.codeHash);
        return row;
      }),
    },
  };
  return { default: db };
});
vi.mock('@/lib/site-owner-code', () => ({
  createOwnerCode: vi.fn(),
  consumeOwnerCode: vi.fn(),
}));

import { getServerSession } from 'next-auth';
import { consumeOwnerCode, createOwnerCode } from '@/lib/site-owner-code';
import {
  ownerCookieName,
  RETRY_STATE_PREFIX,
  signOwnerToken,
  stateCookieName,
} from '@/lib/site-owner-session';
import prisma from '@/server/db';
import { GET as authorize, POST as confirm } from './authorize/route';
import { GET as callback } from './callback/route';
import { GET as me } from './me/route';
import { POST as signout } from './signout/route';

const session = getServerSession as ReturnType<typeof vi.fn>;
const siteFind = prisma.site.findUnique as ReturnType<typeof vi.fn>;
const createCode = createOwnerCode as ReturnType<typeof vi.fn>;
const consumeCode = consumeOwnerCode as ReturnType<typeof vi.fn>;

const CLOUD = 'cloud.test.localhost';
const SITE_HOST = 'notes-alice.test.localhost';
const STATE = 'state-0123456789abcdef';
const SITE = {
  id: 'site-1',
  userId: 'owner-1',
  subdomain: 'notes-alice',
  customDomain: null as string | null,
  customDomainLiveAt: null as Date | null,
  plan: 'FREE' as 'FREE' | 'PREMIUM',
  members: [] as { userId: string; role?: string }[],
};
const EDITED = {
  ...SITE,
  plan: 'PREMIUM' as const,
  members: [{ userId: 'ed-1', role: 'ADMIN' }],
};
const CANNOT_MANAGE = 'You are signed in, but you cannot manage this site.';
const params = (siteId = 'site-1') => ({
  params: Promise.resolve({ siteId }),
});
const get = (host: string, path: string, cookie?: string) =>
  new NextRequest(`http://${host}${path}`, {
    headers: { host, ...(cookie ? { cookie } : {}) },
  });
const STATE_COOKIE = `${stateCookieName()}=${STATE}`;
const LIVE_CUSTOM = {
  ...SITE,
  customDomain: 'notes.example.com',
  customDomainLiveAt: new Date('2026-01-01T00:00:00Z'),
};
/** The confirm page's form, posted back to authorize on the cloud host. */
const postConfirm = (
  fields: Record<string, string>,
  { origin = `http://${CLOUD}`, host = CLOUD } = {} as {
    origin?: string | null;
    host?: string;
  },
) =>
  new NextRequest(`http://${host}/api/sites/id/site-1/owner/authorize`, {
    method: 'POST',
    headers: {
      host,
      'content-type': 'application/x-www-form-urlencoded',
      ...(origin ? { origin } : {}),
    },
    body: new URLSearchParams(fields).toString(),
  });
/** Expect authorize's confirm page, naming `host`, and no code issued. */
async function expectConfirmPage(res: Response, host: string) {
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^text\/html/);
  const html = await res.text();
  expect(html).toContain(`Continue to ${host}?`);
  expect(createCode).not.toHaveBeenCalled();
  return html;
}

/** Run the real one-time code module (host binding) instead of the stubs. */
async function useRealCodes() {
  const real = await vi.importActual<typeof import('@/lib/site-owner-code')>(
    '@/lib/site-owner-code',
  );
  createCode.mockImplementation(real.createOwnerCode);
  consumeCode.mockImplementation(real.consumeOwnerCode);
}

beforeEach(() => {
  vi.clearAllMocks();
  codeRows.clear();
  inviteDb.users.clear();
  inviteDb.invites = [];
  inviteDb.members = [];
  siteFind.mockResolvedValue(SITE);
  session.mockResolvedValue({ user: { id: 'owner-1' } });
  createCode.mockResolvedValue('the-code');
  consumeCode.mockResolvedValue('owner-1');
});

describe('GET owner/authorize (cloud)', () => {
  const base = '/api/sites/id/site-1/owner/authorize?return=%2Fnotes%2Fdraft';
  const path = `${base}&state=${STATE}&host=${SITE_HOST}`;
  // Started on a host that is not one of the site's (or an old client): no host.
  const noHostPath = `${base}&state=${STATE}`;
  const callbackOn = (host: string) =>
    `http://${host}/_flowershow/site/callback?code=the-code&state=${STATE}&return=%2Fnotes%2Fdraft`;

  it('sends the owner back to the site host with a one-time code', async () => {
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(createCode).toHaveBeenCalledWith('site-1', 'owner-1', SITE_HOST);
  });

  it('uses the custom domain once it is live (after the confirm page)', async () => {
    siteFind.mockResolvedValue(LIVE_CUSTOM);
    const res = await authorize(get(CLOUD, noHostPath), params());
    await expectConfirmPage(res, 'notes.example.com');
    const ok = await confirm(
      postConfirm({ return: '/notes/draft', state: STATE, host: '' }),
      params(),
    );
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe(callbackOn('notes.example.com'));
  });

  it('uses the site host while the custom domain is pending', async () => {
    siteFind.mockResolvedValue({ ...SITE, customDomain: 'notes.example.com' });
    const res = await authorize(get(CLOUD, noHostPath), params());
    expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
  });

  it('authorize sends the callback to the starting host when it is one of the site’s hosts', async () => {
    // Live custom domain, sign-in started on the subdomain: stays there.
    const live = {
      ...SITE,
      customDomain: 'Notes.Example.com',
      customDomainLiveAt: new Date('2026-01-01T00:00:00Z'),
    };
    siteFind.mockResolvedValue(live);
    const onSub = await authorize(get(CLOUD, path), params());
    expect(onSub.headers.get('location')).toBe(callbackOn(SITE_HOST));
    expect(createCode).toHaveBeenLastCalledWith('site-1', 'owner-1', SITE_HOST);
    // Started on the live custom domain: back there, once confirmed.
    createCode.mockClear();
    const onCustom = await authorize(
      get(CLOUD, `${base}&state=${STATE}&host=notes.example.com`),
      params(),
    );
    await expectConfirmPage(onCustom, 'notes.example.com');
    const confirmed = await confirm(
      postConfirm({
        return: '/notes/draft',
        state: STATE,
        host: 'notes.example.com',
      }),
      params(),
    );
    expect(confirmed.headers.get('location')).toBe(
      callbackOn('notes.example.com'),
    );
    expect(createCode).toHaveBeenLastCalledWith(
      'site-1',
      'owner-1',
      'notes.example.com',
    );

    // A host that is not the site's never receives the code.
    siteFind.mockResolvedValue(SITE);
    for (const evil of ['evil.example', 'evil-bob.test.localhost', '']) {
      const res = await authorize(
        get(CLOUD, `${base}&state=${STATE}&host=${encodeURIComponent(evil)}`),
        params(),
      );
      expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
    }
  });

  it('authorize never sends a code to a custom domain that is not live: it may point anywhere', async () => {
    siteFind.mockResolvedValue({ ...SITE, customDomain: 'notes.example.com' });
    const res = await authorize(
      get(CLOUD, `${base}&state=${STATE}&host=notes.example.com`),
      params(),
    );
    expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
    expect(createCode).toHaveBeenCalledWith('site-1', 'owner-1', SITE_HOST);
  });

  it('a code issued for one host is refused at a callback on another, even with the state cookie', async () => {
    await useRealCodes();
    siteFind.mockResolvedValue(LIVE_CUSTOM);
    // Issued for the custom domain (say its DNS now points at someone else's server).
    const issued = await confirm(
      postConfirm({ return: '/', state: STATE, host: 'notes.example.com' }),
      params(),
    );
    const sent = new URL(issued.headers.get('location')!);
    expect(sent.host).toBe('notes.example.com');
    const code = sent.searchParams.get('code')!;

    // Replayed on the subdomain with a matching state cookie: refused.
    const replay = `/_flowershow/site/callback?code=${encodeURIComponent(code)}&state=${STATE}&return=%2F`;
    const res = await callback(get(SITE_HOST, replay, STATE_COOKIE), params());
    expect(res.headers.get('location')).toBe(
      '/_flowershow/site/signin?return=%2F&retry=1',
    );
    expect(
      res.headers.getSetCookie().filter((c) => c.startsWith(ownerCookieName())),
    ).toEqual([]);

    // Where it was sent, it still works.
    const ok = await callback(
      get('notes.example.com', replay, STATE_COOKIE),
      params(),
    );
    expect(ok.status).toBe(303);
  });

  it('authorize carries state and host through login and to the callback', async () => {
    session.mockResolvedValue(null);
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location')!);
    expect(location.host).toBe(CLOUD);
    expect(location.pathname).toBe('/login');
    const callbackUrl = location.searchParams.get('callbackUrl')!;
    expect(callbackUrl).toBe(path);
    expect(callbackUrl).toContain(`state=${STATE}`);
    expect(createCode).not.toHaveBeenCalled();

    // Back from login, signed in: the code goes to the starting host with the state.
    session.mockResolvedValue({ user: { id: 'owner-1' } });
    const back = await authorize(get(CLOUD, callbackUrl), params());
    const to = new URL(back.headers.get('location')!);
    expect(to.host).toBe(SITE_HOST);
    expect(to.searchParams.get('state')).toBe(STATE);
  });

  it('authorize without a valid state restarts at the site’s own signin', async () => {
    for (const bad of ['', '&state=short', `&state=${STATE}%26x%3D1`]) {
      const res = await authorize(get(CLOUD, `${base}${bad}`), params());
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(
        `http://${SITE_HOST}/_flowershow/site/signin?return=%2Fnotes%2Fdraft`,
      );
    }
    expect(createCode).not.toHaveBeenCalled();
  });

  it('authorize issues a code silently to a member when the target is the subdomain', async () => {
    const cases: [string, typeof SITE][] = [
      ['owner-1', SITE],
      ['ed-1', { ...EDITED, members: [{ userId: 'ed-1', role: 'ADMIN' }] }],
      ['ed-1', { ...EDITED, members: [{ userId: 'ed-1', role: 'EDITOR' }] }],
      ['ed-1', { ...EDITED, members: [{ userId: 'ed-1', role: 'VIEWER' }] }],
      ['ed-1', { ...EDITED, members: [{ userId: 'ed-1', role: 'COMMENTER' }] }],
      ['ed-1', { ...EDITED, plan: 'FREE' }], // lapsed: no new information
    ];
    for (const [userId, site] of cases) {
      createCode.mockClear();
      session.mockResolvedValue({ user: { id: userId } });
      siteFind.mockResolvedValue(site);
      const res = await authorize(get(CLOUD, path), params());
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
      expect(createCode).toHaveBeenCalledTimes(1);
      expect(createCode).toHaveBeenCalledWith('site-1', userId, SITE_HOST);
    }
  });

  it('authorize asks a non-member to confirm, and issues no code until they do', async () => {
    session.mockResolvedValue({ user: { id: 'mallory' } });
    inviteDb.users.set('mallory', { email: 'mallory@example.com' });
    siteFind.mockResolvedValue(EDITED);
    const res = await authorize(get(CLOUD, path), params());
    const html = await expectConfirmPage(res, SITE_HOST);
    expect(html).toContain('mallory@example.com');
    expect(html).toContain(`${SITE_HOST} will know it`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toBe(
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://${SITE_HOST}; frame-ancestors 'none'`,
    );
    // Not no-referrer: browsers would send `Origin: null` on the POST.
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    // The form posts the handshake back here; Cancel goes to the dashboard.
    expect(html).toContain(
      '<form method="POST" action="/api/sites/id/site-1/owner/authorize">',
    );
    expect(html).toContain('name="return" value="/notes/draft"');
    expect(html).toContain(`name="state" value="${STATE}"`);
    expect(html).toContain(`name="host" value="${SITE_HOST}"`);
    expect(html).toContain('<a href="/">Cancel</a>');
  });

  it('authorize asks a member to confirm when the target is the custom domain', async () => {
    siteFind.mockResolvedValue(LIVE_CUSTOM); // owner-1 owns it
    const res = await authorize(
      get(CLOUD, `${base}&state=${STATE}&host=notes.example.com`),
      params(),
    );
    await expectConfirmPage(res, 'notes.example.com');
  });

  it('the confirm page escapes the host and email', async () => {
    session.mockResolvedValue({ user: { id: 'mallory' } });
    inviteDb.users.set('mallory', {
      email: '"><script>alert(1)</script>@example.com',
    });
    siteFind.mockResolvedValue(EDITED);
    const res = await authorize(get(CLOUD, path), params());
    const html = await res.text();
    expect(html).not.toContain('<script>');
    expect(html).toContain(
      '&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;@example.com',
    );
    // The return path and the starting host are attacker-chosen too.
    const evil = await authorize(
      get(
        CLOUD,
        `/api/sites/id/site-1/owner/authorize?return=${encodeURIComponent('/a"><script>x</script>')}&state=${STATE}&host=${encodeURIComponent('"><script>y</script>')}`,
      ),
      params(),
    );
    const evilHtml = await evil.text();
    expect(evilHtml).not.toContain('<script>');
    expect(evilHtml).toContain(
      'name="host" value="&quot;&gt;&lt;script&gt;y&lt;/script&gt;"',
    );
  });

  describe('confirm POST', () => {
    const fields = { return: '/notes/draft', state: STATE, host: SITE_HOST };
    beforeEach(() => {
      session.mockResolvedValue({ user: { id: 'mallory' } });
      siteFind.mockResolvedValue(LIVE_CUSTOM);
    });

    it('confirm POST issues the code and redirects to the callback on the target host', async () => {
      await useRealCodes();
      const res = await confirm(
        postConfirm({ ...fields, host: 'notes.example.com' }),
        params(),
      );
      expect(res.status).toBe(303);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const to = new URL(res.headers.get('location')!);
      expect(to.host).toBe('notes.example.com');
      expect(to.pathname).toBe('/_flowershow/site/callback');
      expect(to.searchParams.get('state')).toBe(STATE);
      expect(to.searchParams.get('return')).toBe('/notes/draft');
      expect(createCode).toHaveBeenCalledWith(
        'site-1',
        'mallory',
        'notes.example.com',
      );
      // Bound to that host: redeems there and nowhere else.
      const replay = `/_flowershow/site/callback?code=${encodeURIComponent(to.searchParams.get('code')!)}&state=${STATE}&return=%2F`;
      const elsewhere = await callback(
        get(SITE_HOST, replay, STATE_COOKIE),
        params(),
      );
      expect(elsewhere.headers.get('location')).toBe(
        '/_flowershow/site/signin?return=%2F&retry=1',
      );
      expect(
        elsewhere.headers
          .getSetCookie()
          .filter((c) => c.startsWith(ownerCookieName())),
      ).toEqual([]);
      expect(
        (
          await callback(
            get('notes.example.com', replay, STATE_COOKIE),
            params(),
          )
        ).status,
      ).toBe(303);
    });

    it('confirm POST sends a host that is not the site’s to its own origin', async () => {
      const res = await confirm(
        postConfirm({ ...fields, host: 'evil.example' }),
        params(),
      );
      expect(res.status).toBe(303);
      expect(new URL(res.headers.get('location')!).host).toBe(
        'notes.example.com',
      );
    });

    it('confirm POST from another origin is refused', async () => {
      for (const origin of [
        'http://evil.example',
        `http://${SITE_HOST}`,
        'null',
        null,
      ]) {
        const res = await confirm(postConfirm(fields, { origin }), params());
        expect(res.status).toBe(403);
      }
      // Not on the cloud host either.
      const off = await confirm(
        postConfirm(fields, {
          host: SITE_HOST,
          origin: `http://${SITE_HOST}`,
        }),
        params(),
      );
      expect(off.status).toBe(403);
      expect(createCode).not.toHaveBeenCalled();
    });

    it('confirm POST without a session goes to login', async () => {
      session.mockResolvedValue(null);
      const res = await confirm(postConfirm(fields), params());
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get('location')!);
      expect(location.host).toBe(CLOUD);
      expect(location.pathname).toBe('/login');
      expect(location.searchParams.get('callbackUrl')).toBe(path);
      expect(createCode).not.toHaveBeenCalled();
    });

    it('confirm POST without a valid state restarts at the site’s own signin', async () => {
      const res = await confirm(
        postConfirm({ ...fields, state: 'short' }),
        params(),
      );
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(
        'http://notes.example.com/_flowershow/site/signin?return=%2Fnotes%2Fdraft',
      );
      expect(createCode).not.toHaveBeenCalled();
    });

    it('confirm POST for a site that does not exist is refused', async () => {
      siteFind.mockResolvedValue(null);
      const res = await confirm(postConfirm(fields), params());
      expect(res.status).toBe(403);
      expect(createCode).not.toHaveBeenCalled();
    });
  });

  describe('reader invites', () => {
    const PAID_SITE = {
      ...SITE,
      plan: 'PREMIUM' as const,
      planSource: null,
      projectName: 'notes',
    };
    const readerInvite = (o: Record<string, unknown> = {}) => ({
      id: 'inv-1',
      siteId: 'site-1',
      email: 'ada@example.com',
      role: 'VIEWER',
      invitedBy: 'owner-1',
      expiresAt: new Date(Date.now() + 86_400_000),
      site: { ...PAID_SITE, projectName: 'notes', user: { username: 'alice' } },
      ...o,
    });
    beforeEach(() => {
      siteFind.mockImplementation(async () => ({
        ...PAID_SITE,
        members: inviteDb.members.map((m) => ({ ...m })),
      }));
    });
    const signInAda = (verified = true) => {
      session.mockResolvedValue({ user: { id: 'ada-1' } });
      inviteDb.users.set('ada-1', {
        email: 'Ada@Example.com',
        emailVerified: verified ? new Date() : null,
      });
    };
    const findFirst = () =>
      prisma.siteInvite.findFirst as ReturnType<typeof vi.fn>;
    const confirmOn = (host: string) =>
      confirm(
        postConfirm({ return: '/notes/draft', state: STATE, host }),
        params(),
      );

    it('a non-member with a pending reader invite gets the confirm page on GET and no member row', async () => {
      inviteDb.invites = [readerInvite()];
      signInAda();
      const res = await authorize(get(CLOUD, path), params());
      const html = await expectConfirmPage(res, SITE_HOST);
      // The page says what Continue will do; GET itself never accepts.
      expect(html).toContain('as a viewer.');
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);
    });

    it('the confirm page names the pending invite (escaped) only when there is one for this account', async () => {
      siteFind.mockImplementation(async () => ({
        ...PAID_SITE,
        projectName: 'Notes <b>&</b>',
        members: [],
      }));
      inviteDb.invites = [readerInvite({ role: 'COMMENTER' })];
      signInAda();
      let html = await expectConfirmPage(
        await authorize(get(CLOUD, path), params()),
        SITE_HOST,
      );
      expect(html).toMatch(
        /You(&#39;|')ll join Notes &lt;b&gt;&amp;&lt;\/b&gt; as a commenter\./,
      );
      expect(html).not.toContain('<b>');

      // Another person's invite, or none: no sentence.
      inviteDb.invites = [readerInvite({ email: 'eve@example.com' })];
      html = await expectConfirmPage(
        await authorize(get(CLOUD, path), params()),
        SITE_HOST,
      );
      expect(html).not.toContain('join');
      inviteDb.invites = [];
      html = await expectConfirmPage(
        await authorize(get(CLOUD, path), params()),
        SITE_HOST,
      );
      expect(html).not.toContain('join');
    });

    it('the invite is accepted on the confirm POST, before the code is issued', async () => {
      for (const role of ['VIEWER', 'COMMENTER']) {
        inviteDb.members = [];
        inviteDb.invites = [readerInvite({ role })];
        signInAda();
        createCode.mockClear();
        const res = await confirmOn(SITE_HOST);
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
        expect(createCode).toHaveBeenCalledTimes(1);
        expect(inviteDb.members).toEqual([
          { siteId: 'site-1', userId: 'ada-1', role, invitedBy: 'owner-1' },
        ]);
        expect(inviteDb.invites).toEqual([]);
        const create = prisma.siteMember.create as ReturnType<typeof vi.fn>;
        expect(create.mock.invocationCallOrder.at(-1)).toBeLessThan(
          createCode.mock.invocationCallOrder[0]!,
        );
      }
      // Now a member: the next sign-in on the subdomain is silent.
      const again = await authorize(get(CLOUD, path), params());
      expect(again.status).toBe(302);
    });

    it('confirm POST ignores a pending invite for another email or an unverified one', async () => {
      inviteDb.invites = [readerInvite({ email: 'eve@example.com' })];
      signInAda();
      let res = await confirmOn(SITE_HOST);
      expect(res.status).toBe(303);
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);

      // Unverified: the accept transaction refuses; sign-in carries on.
      inviteDb.invites = [readerInvite()];
      signInAda(false);
      res = await confirmOn(SITE_HOST);
      expect(res.status).toBe(303);
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);
    });

    it('confirm POST on a lapsed site creates no member and still issues the code', async () => {
      const lapsed = { ...PAID_SITE, plan: 'FREE' as const };
      inviteDb.invites = [
        readerInvite({
          site: {
            ...lapsed,
            projectName: 'notes',
            user: { username: 'alice' },
          },
        }),
      ];
      signInAda();
      const res = await confirmOn(SITE_HOST);
      expect(res.status).toBe(303);
      expect(createCode).toHaveBeenCalledWith('site-1', 'ada-1', SITE_HOST);
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);
    });

    it('confirm POST does not auto-accept an EDITOR or ADMIN invite, and none before state validates', async () => {
      for (const role of ['EDITOR', 'ADMIN']) {
        inviteDb.invites = [readerInvite({ role })];
        signInAda();
        const res = await confirmOn(SITE_HOST);
        expect(res.status).toBe(303);
        expect(inviteDb.members).toEqual([]);
        expect(inviteDb.invites).toHaveLength(1);
      }
      expect(findFirst().mock.calls[0]![0].where.role).toEqual({
        in: ['VIEWER', 'COMMENTER'],
      });

      // No valid state: nothing accepted.
      findFirst().mockClear();
      inviteDb.invites = [readerInvite()];
      signInAda();
      const res = await confirm(
        postConfirm({ return: '/notes/draft', state: 'short', host: '' }),
        params(),
      );
      expect(res.headers.get('location')).toBe(
        `http://${SITE_HOST}/_flowershow/site/signin?return=%2Fnotes%2Fdraft`,
      );
      expect(findFirst()).not.toHaveBeenCalled();
      expect(inviteDb.members).toEqual([]);
    });

    it('the confirm page offers to accept a pending EDITOR or ADMIN invite', async () => {
      for (const [role, label] of [
        ['EDITOR', 'an editor'],
        ['ADMIN', 'an admin'],
      ]) {
        inviteDb.invites = [readerInvite({ role })];
        signInAda();
        const html = await expectConfirmPage(
          await authorize(get(CLOUD, path), params()),
          SITE_HOST,
        );
        expect(html).toMatch(new RegExp(`ll join notes as ${label}\\.`));
        expect(html).toContain('>Accept and continue</button>');
        expect(html).toContain(
          `<input type="hidden" name="accept" value="${role}">`,
        );
        // GET never accepts, even with accept in the query.
        const withAccept = await authorize(
          get(CLOUD, `${path}&accept=${role}`),
          params(),
        );
        expect(withAccept.status).toBe(200);
        expect(inviteDb.members).toEqual([]);
      }
      // A reader invite keeps the plain Continue and no accept field.
      inviteDb.invites = [readerInvite()];
      const html = await expectConfirmPage(
        await authorize(get(CLOUD, path), params()),
        SITE_HOST,
      );
      expect(html).toContain('>Continue</button>');
      expect(html).not.toContain('name="accept"');
    });

    it('Accept and continue joins as the invited EDITOR or ADMIN, before the code is issued', async () => {
      for (const role of ['EDITOR', 'ADMIN']) {
        inviteDb.members = [];
        inviteDb.invites = [readerInvite({ role })];
        signInAda();
        createCode.mockClear();
        const res = await confirm(
          postConfirm({
            return: '/notes/draft',
            state: STATE,
            host: SITE_HOST,
            accept: role,
          }),
          params(),
        );
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe(callbackOn(SITE_HOST));
        expect(inviteDb.members).toEqual([
          { siteId: 'site-1', userId: 'ada-1', role, invitedBy: 'owner-1' },
        ]);
        expect(inviteDb.invites).toEqual([]);
        const create = prisma.siteMember.create as ReturnType<typeof vi.fn>;
        expect(create.mock.invocationCallOrder.at(-1)).toBeLessThan(
          createCode.mock.invocationCallOrder[0]!,
        );
      }
    });

    it('Accept and continue accepts only the role the page showed', async () => {
      // The page said editor; the owner re-invited as admin since.
      inviteDb.invites = [readerInvite({ role: 'ADMIN' })];
      signInAda();
      const res = await confirm(
        postConfirm({
          return: '/notes/draft',
          state: STATE,
          host: SITE_HOST,
          accept: 'EDITOR',
        }),
        params(),
      );
      expect(res.status).toBe(303);
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);

      // A made-up value accepts nothing beyond a plain Continue.
      inviteDb.invites = [readerInvite({ role: 'EDITOR' })];
      await confirm(
        postConfirm({
          return: '/notes/draft',
          state: STATE,
          host: SITE_HOST,
          accept: 'OWNER',
        }),
        params(),
      );
      expect(inviteDb.members).toEqual([]);
    });

    it('Accept and continue still refuses another email or an unverified one', async () => {
      const acceptOn = () =>
        confirm(
          postConfirm({
            return: '/notes/draft',
            state: STATE,
            host: SITE_HOST,
            accept: 'EDITOR',
          }),
          params(),
        );
      inviteDb.invites = [
        readerInvite({ role: 'EDITOR', email: 'eve@example.com' }),
      ];
      signInAda();
      let res = await acceptOn();
      expect(res.status).toBe(303);
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);

      inviteDb.invites = [readerInvite({ role: 'EDITOR' })];
      signInAda(false);
      res = await acceptOn();
      expect(res.status).toBe(303);
      expect(inviteDb.members).toEqual([]);
      expect(inviteDb.invites).toHaveLength(1);
    });

    it('an invitee signing in on the custom domain confirms, then joins', async () => {
      siteFind.mockImplementation(async () => ({
        ...PAID_SITE,
        customDomain: LIVE_CUSTOM.customDomain,
        customDomainLiveAt: LIVE_CUSTOM.customDomainLiveAt,
        members: inviteDb.members.map((m) => ({ ...m })),
      }));
      inviteDb.invites = [readerInvite()];
      signInAda();
      const res = await authorize(
        get(CLOUD, `${base}&state=${STATE}&host=notes.example.com`),
        params(),
      );
      await expectConfirmPage(res, 'notes.example.com');
      expect(inviteDb.members).toEqual([]);
      const ok = await confirmOn('notes.example.com');
      expect(ok.status).toBe(303);
      expect(inviteDb.members).toHaveLength(1);
    });
  });

  it('authorize still refuses a site that does not exist', async () => {
    siteFind.mockResolvedValue(null);
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(CANNOT_MANAGE);
    expect(createCode).not.toHaveBeenCalled();
  });

  it('404s for a site with no address to sign in to', async () => {
    siteFind.mockResolvedValue({ ...SITE, subdomain: '' });
    const res = await authorize(get(CLOUD, path), params());
    expect(res.status).toBe(404);
    expect(createCode).not.toHaveBeenCalled();
  });

  it.each(['https://evil.com', '//evil.com', '/\\evil.com'])(
    'never forwards an absolute return (%s)',
    async (evil) => {
      const res = await authorize(
        get(
          CLOUD,
          `/api/sites/id/site-1/owner/authorize?return=${encodeURIComponent(evil)}&state=${STATE}`,
        ),
        params(),
      );
      const location = new URL(res.headers.get('location')!);
      expect(location.host).toBe(SITE_HOST);
      expect(location.searchParams.get('return')).toBe('/');
    },
  );

  it('moves to the cloud host when called on another host', async () => {
    const res = await authorize(get(SITE_HOST, path), params());
    const location = new URL(res.headers.get('location')!);
    expect(location.host).toBe(CLOUD);
    expect(location.searchParams.get('state')).toBe(STATE);
    expect(location.searchParams.get('host')).toBe(SITE_HOST);
    expect(session).not.toHaveBeenCalled();
    expect(createCode).not.toHaveBeenCalled();
  });
});

describe('GET owner/callback (site host)', () => {
  const path = `/_flowershow/site/callback?code=the-code&state=${STATE}&return=%2Fnotes`;
  const RESTART = '/_flowershow/site/signin?return=%2Fnotes&retry=1';

  it('callback sets the site cookie for any account and clears the state cookie', async () => {
    for (const userId of ['owner-1', 'ed-1', 'stranger']) {
      consumeCode.mockResolvedValue(userId);
      const res = await callback(get(SITE_HOST, path, STATE_COOKIE), params());
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/notes');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      const [site, state] = res.headers.getSetCookie();
      expect(site).toMatch(new RegExp(`^${ownerCookieName()}=`));
      expect(site).toContain('HttpOnly');
      expect(site).toContain('SameSite=Lax');
      expect(site).toContain('Path=/');
      expect(site).toContain(`Max-Age=${7 * 24 * 3600}`);
      expect(site).not.toMatch(/domain=/i);
      expect(state).toMatch(new RegExp(`^${stateCookieName()}=;`));
      expect(state).toContain('Max-Age=0');
      expect(state).toContain('Path=/');
      expect(state).not.toMatch(/domain=/i);
    }
    expect(consumeCode).toHaveBeenCalledWith('the-code', 'site-1', SITE_HOST);
  });

  it('callback refuses a missing or mismatched state cookie and sets no site cookie', async () => {
    const cases: [string, string | undefined][] = [
      [path, undefined], // no cookie: a link opened in a browser that did not start sign-in
      [path, `${stateCookieName()}=other-state-0123456789`],
      [path.replace(`&state=${STATE}`, ''), STATE_COOKIE], // no state param
      [path.replace(`&state=${STATE}`, '&state='), `${stateCookieName()}=`],
    ];
    for (const [p, cookie] of cases) {
      const res = await callback(get(SITE_HOST, p, cookie), params());
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe(RESTART);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    // The presented code is spent anyway (see the next test).
    expect(consumeCode).toHaveBeenCalledTimes(cases.length);
  });

  it('a code presented with a mismatched state is spent: the retry with the right state gets nothing', async () => {
    await useRealCodes();
    siteFind.mockResolvedValue(SITE);
    const code = await createOwnerCode('site-1', 'owner-1', SITE_HOST);
    const p = `/_flowershow/site/callback?code=${encodeURIComponent(code)}&state=${STATE}&return=%2F`;

    // Same-origin script reads this URL after the state check fails ...
    const mismatched = await callback(
      get(SITE_HOST, p, `${stateCookieName()}=other-state-0123456789`),
      params(),
    );
    expect(mismatched.headers.getSetCookie()).toEqual([]);

    // ... and replays it with a matching state cookie: nothing.
    const retry = await callback(get(SITE_HOST, p, STATE_COOKIE), params());
    expect(retry.headers.get('location')).toBe(
      '/_flowershow/site/signin?return=%2F&retry=1',
    );
    expect(
      retry.headers
        .getSetCookie()
        .filter((c) => c.startsWith(ownerCookieName())),
    ).toEqual([]);
  });

  it('rejects an expired, used or wrong-site code, and still spends the matched state', async () => {
    consumeCode.mockResolvedValue(null);
    const res = await callback(get(SITE_HOST, path, STATE_COOKIE), params());
    expect(res.headers.get('location')).toBe(RESTART);
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(new RegExp(`^${stateCookieName()}=;`));
    expect(cookies[0]).toContain('Max-Age=0');
  });

  it('callback sets the cookie; me then reports role null', async () => {
    consumeCode.mockResolvedValue('former-owner');
    const res = await callback(get(SITE_HOST, path, STATE_COOKIE), params());
    expect(res.status).toBe(303);
    const siteCookie = res.headers.getSetCookie()[0]!.split(';')[0];
    const status = await me(
      get(SITE_HOST, '/_flowershow/site/me', siteCookie),
      params(),
    );
    expect(await status.json()).toEqual({
      isOwner: false,
      role: null,
      canComment: false,
    });
  });

  it("refuses to set the cookie on a host that isn't the site's own", async () => {
    const res = await callback(
      get('evil-bob.test.localhost', path, STATE_COOKIE),
      params(),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(consumeCode).not.toHaveBeenCalled();
  });

  it('restarts sign-in once, then shows a page with a Sign in button', async () => {
    const first = await callback(get(SITE_HOST, path), params());
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe(RESTART);
    expect(first.headers.get('cache-control')).toBe('no-store');

    // The restarted flow's state says so: with cookies blocked it stops here
    // rather than looping between the hosts.
    const second = await callback(
      get(SITE_HOST, path.replace(STATE, `${RETRY_STATE_PREFIX}${STATE}`)),
      params(),
    );
    expect(second.status).toBe(400);
    expect(second.headers.get('location')).toBeNull();
    expect(second.headers.getSetCookie()).toEqual([]);
    const html = await second.text();
    expect(html).toContain('href="/_flowershow/site/signin?return=%2Fnotes"');
    expect(html).toContain('>Sign in</a>');
  });

  it('a restarted flow that matches signs in as usual', async () => {
    consumeCode.mockResolvedValue('ed-1');
    const state = `${RETRY_STATE_PREFIX}${STATE}`;
    const res = await callback(
      get(
        SITE_HOST,
        path.replace(STATE, state),
        `${stateCookieName()}=${state}`,
      ),
      params(),
    );
    expect(res.headers.get('location')).toBe('/notes');
    expect(res.headers.getSetCookie()[0]).toMatch(
      new RegExp(`^${ownerCookieName()}=`),
    );
  });

  it('never restarts to another host, whatever `return` says', async () => {
    const res = await callback(
      get(
        SITE_HOST,
        `/_flowershow/site/callback?code=c&state=${STATE}&return=%2F%2Fevil.com`,
      ),
      params(),
    );
    expect(res.headers.get('location')).toBe(
      '/_flowershow/site/signin?return=%2F&retry=1',
    );
  });

  it.each(['https://evil.com', '//evil.com', '/\\evil.com'])(
    'never redirects off the site (%s)',
    async (evil) => {
      const res = await callback(
        get(
          SITE_HOST,
          `/_flowershow/site/callback?code=c&state=${STATE}&return=${encodeURIComponent(evil)}`,
          STATE_COOKIE,
        ),
        params(),
      );
      expect(res.headers.get('location')).toBe('/');
    },
  );
});

describe('GET owner/me', () => {
  const cookieFor = async (
    userId: string,
    siteId = 'site-1',
    host = SITE_HOST,
  ) => `${ownerCookieName()}=${await signOwnerToken({ siteId, userId, host })}`;
  const NOBODY = { isOwner: false, role: null, canComment: false };
  const meAs = async (userId: string) =>
    (
      await me(
        get(SITE_HOST, '/_flowershow/site/me', await cookieFor(userId)),
        params(),
      )
    ).json();

  it('is false for an anonymous visitor, and never cached', async () => {
    const res = await me(get(SITE_HOST, '/_flowershow/owner/me'), params());
    expect(await res.json()).toEqual(NOBODY);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('is true with a valid owner cookie', async () => {
    expect(await meAs('owner-1')).toEqual({
      isOwner: true,
      role: 'owner',
      canComment: true,
    });
  });

  it('me reports role and canComment: viewer {false, viewer, false}; commenter canComment; editor isOwner; stranger role null', async () => {
    const as = (role: string) =>
      siteFind.mockResolvedValue({
        ...EDITED,
        members: [{ userId: 'ed-1', role }],
      });
    as('VIEWER');
    expect(await meAs('ed-1')).toEqual({
      isOwner: false,
      role: 'viewer',
      canComment: false,
    });
    as('COMMENTER');
    expect(await meAs('ed-1')).toEqual({
      isOwner: false,
      role: 'commenter',
      canComment: true,
    });
    as('EDITOR');
    expect(await meAs('ed-1')).toEqual({
      isOwner: true,
      role: 'editor',
      canComment: true,
    });
    siteFind.mockResolvedValue({ ...EDITED, members: [] });
    expect(await meAs('stranger')).toEqual(NOBODY);
  });

  it('me reports role null for a lapsed member', async () => {
    siteFind.mockResolvedValue({ ...EDITED, plan: 'FREE' });
    expect(await meAs('ed-1')).toEqual(NOBODY);
  });

  it('is false for a cookie minted for another site', async () => {
    const res = await me(
      get(
        SITE_HOST,
        '/_flowershow/owner/me',
        await cookieFor('owner-1', 'site-2'),
      ),
      params(),
    );
    expect(await res.json()).toEqual(NOBODY);
  });

  it('is false for a cookie minted for another host', async () => {
    const res = await me(
      get(
        SITE_HOST,
        '/_flowershow/owner/me',
        await cookieFor('owner-1', 'site-1', 'notes.example.com'),
      ),
      params(),
    );
    expect(await res.json()).toEqual(NOBODY);
  });

  it('is false for a forged cookie value', async () => {
    const res = await me(
      get(
        SITE_HOST,
        '/_flowershow/owner/me',
        `${ownerCookieName()}=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvd25lci0xIn0.forged`,
      ),
      params(),
    );
    expect(await res.json()).toEqual(NOBODY);
  });

  it('is false once the site has a different owner', async () => {
    siteFind.mockResolvedValue({ ...SITE, userId: 'new-owner' });
    expect(await meAs('owner-1')).toEqual(NOBODY);
  });
});

describe('GET owner/me (editors)', () => {
  it('me is true for an editor cookie and false after removal', async () => {
    const token = await signOwnerToken({
      siteId: 'site-1',
      userId: 'ed-1',
      host: SITE_HOST,
    });
    const cookie = `${ownerCookieName()}=${token}`;
    siteFind.mockResolvedValue(EDITED);
    const before = await me(
      get(SITE_HOST, '/_flowershow/owner/me', cookie),
      params(),
    );
    expect((await before.json()).isOwner).toBe(true);
    expect(siteFind).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'site-1' },
        select: expect.objectContaining({
          members: {
            where: { userId: 'ed-1' },
            select: { userId: true, role: true },
          },
        }),
      }),
    );

    siteFind.mockResolvedValue({ ...EDITED, members: [] });
    const after = await me(
      get(SITE_HOST, '/_flowershow/owner/me', cookie),
      params(),
    );
    expect((await after.json()).isOwner).toBe(false);
  });
});

describe('POST owner/signout', () => {
  const post = (origin?: string) =>
    new Request(`http://${SITE_HOST}/_flowershow/site/signout`, {
      method: 'POST',
      headers: { host: SITE_HOST, ...(origin ? { origin } : {}) },
    });

  it('clears the cookie', async () => {
    const res = await signout(post(`http://${SITE_HOST}`));
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(new RegExp(`^${ownerCookieName()}=;`));
    expect(cookie).toMatch(/Max-Age=0/i);
  });

  it('refuses a cross-origin or Origin-less sign-out (logout CSRF from a sibling site)', async () => {
    for (const origin of ['http://evil-bob.test.localhost', undefined]) {
      const res = await signout(post(origin));
      expect(res.status).toBe(403);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });
});
