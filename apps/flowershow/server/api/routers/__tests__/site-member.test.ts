import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  revalidateTag: vi.fn(),
}));
vi.mock('@/server/auth', () => ({
  getSession: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/lib/stripe', () => ({ stripe: {} }));
vi.mock('@/lib/typesense', () => ({ deleteSiteCollection: vi.fn() }));
vi.mock('@/lib/server-posthog', () => {
  const client = {
    capture: vi.fn(),
    captureException: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  return { default: () => client, __esModule: true };
});
vi.mock('@/lib/domains', () => ({
  addDomainToVercel: vi.fn(),
  removeDomainAndVariantFromVercelProject: vi.fn(),
  validDomainRegex: /./,
}));
vi.mock('@/lib/github', () => ({
  fetchGitHubScopes: vi.fn(),
  fetchGitHubScopeRepositories: vi.fn(),
}));
vi.mock('@/lib/transactional-email', () => ({
  sendTransactionalEmail: vi.fn().mockResolvedValue({ sent: true }),
}));

import { Prisma } from '@prisma/client';
import { render } from '@react-email/components';
import { appRouter } from '@/server/api/root';
import { sendTransactionalEmail } from '@/lib/transactional-email';
import PostHogClient from '@/lib/server-posthog';
import { INVITE_TTL_MS, hashInviteToken } from '@/lib/site-invites';
import { inviteLanding } from '@/lib/site-authz';
import SiteInviteEmail, {
  siteInviteSubject,
  siteInviteVerb,
} from '@/emails/site-invite';

type Site = {
  id: string;
  userId: string;
  plan: 'FREE' | 'PREMIUM';
  planSource?: string | null;
  projectName: string;
  subdomain: string;
  customDomain?: string | null;
  customDomainLiveAt?: Date | null;
  user: { email: string; name: string; username: string };
};

const premium: Site = {
  id: 'site-1',
  userId: 'owner-1',
  plan: 'PREMIUM',
  projectName: 'notes',
  subdomain: 'notes',
  customDomain: null,
  user: { email: 'Owner@Example.com', name: 'Olu', username: 'olu' },
};
const lapsedSite: Site = { ...premium, plan: 'FREE' };

/** Users the invite path loads by id (for the inviter's name). */
const defaultUsersById: Record<string, any> = {
  'owner-1': premium.user,
  'admin-1': {
    email: 'admin@example.com',
    name: 'Ada Admin',
    username: 'adaadmin',
  },
};

const admin = (userId = 'admin-1') => ({ userId, role: 'ADMIN' });
const editor = (userId = 'editor-1') => ({ userId, role: 'EDITOR' });

/**
 * `members` rows carry `role` (default EDITOR) and `siteId` (default site-1);
 * `siteMember.findUnique` returns any member's row, including an inviter's.
 * `invites` rows carry `role` and `invitedBy`.
 */
function makeDb({
  site,
  members = [],
  invites = [],
  users = [],
  usersById = defaultUsersById,
  me = null,
  memberCount,
}: {
  site: Site | null;
  members?: any[];
  invites?: any[];
  users?: any[];
  usersById?: Record<string, any>;
  me?: any;
  memberCount?: number;
  callerId?: string;
}) {
  const roleOf = (m: any) => m.role ?? 'EDITOR';
  const db: any = {
    site: {
      // Mirrors siteAuthzSelect: members filtered to the caller.
      findUnique: vi.fn(async ({ select }: any) => {
        if (!site) return null;
        const callerFilter = select?.members?.where?.userId;
        return {
          ...site,
          members: members
            .filter((m) => m.userId === callerFilter)
            .map((m) => ({ userId: m.userId, role: roleOf(m) })),
        };
      }),
    },
    siteMember: {
      findMany: vi.fn(async () =>
        members.map((m) => ({
          siteId: m.siteId ?? 'site-1',
          userId: m.userId,
          role: roleOf(m),
          createdAt: new Date('2026-01-01'),
          user: {
            username: m.username ?? m.userId,
            name: m.name ?? null,
            email: m.email ?? `${m.userId}@example.com`,
          },
        })),
      ),
      count: vi.fn(async () => memberCount ?? members.length),
      findUnique: vi.fn(async ({ where }: any) => {
        const key = where.siteId_userId;
        const m = members.find(
          (r) =>
            r.userId === key.userId && (r.siteId ?? 'site-1') === key.siteId,
        );
        return m ? { id: 'mem-1', userId: m.userId, role: roleOf(m) } : null;
      }),
      create: vi.fn(async ({ data }: any) => ({ id: 'mem-new', ...data })),
      delete: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    siteInvite: {
      findMany: vi.fn(async ({ where }: any = {}) =>
        where?.email
          ? invites.filter(
              (i) =>
                i.email === where.email &&
                (!where.expiresAt?.gt || i.expiresAt > where.expiresAt.gt),
            )
          : invites,
      ),
      findUnique: vi.fn(
        async ({ where }: any) =>
          invites.find((i) =>
            where.tokenHash
              ? i.tokenHash === where.tokenHash
              : i.id === where.id,
          ) ?? null,
      ),
      delete: vi.fn(async () => ({})),
      count: vi.fn(async () => invites.length),
      create: vi.fn(async ({ data }: any) => ({
        id: 'inv-1',
        email: data.email,
        role: data.role,
        expiresAt: data.expiresAt,
      })),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      findFirst: vi.fn(
        async ({ where }: any) =>
          invites.find((i) =>
            where.id
              ? i.id === where.id && (i.siteId ?? 'site-1') === where.siteId
              : i.email === where.email,
          ) ?? null,
      ),
    },
    user: {
      // `me` answers the caller lookup (the one that reads emailVerified);
      // every other lookup by id (an inviter's name) reads `usersById`.
      findUnique: vi.fn(async ({ where, select }: any) =>
        select?.emailVerified
          ? (me ?? usersById[where.id] ?? null)
          : (usersById[where.id] ?? null),
      ),
      findMany: vi.fn(async ({ where }: any) =>
        Object.entries(usersById)
          .filter(([id]) => where.id.in.includes(id))
          .map(([id, u]) => ({ id, name: u.name, username: u.username })),
      ),
      findFirst: vi.fn(
        async ({ where }: any) =>
          users.find(
            (u) =>
              u.email.toLowerCase() === where.email.equals.toLowerCase() &&
              (u.memberOf ?? []).includes(where.siteMemberships.some.siteId),
          ) ?? null,
      ),
    },
    $transaction: vi.fn(async (fn: any) => fn(db)),
  };
  return db;
}

function createCallerAs(db: unknown, id: string) {
  return appRouter.createCaller({
    session: { user: { id }, expires: '' } as any,
    db: db as any,
    headers: new Headers(),
    siteViewerCache: new Map(),
  });
}

const posthog = () => (PostHogClient as any)();

beforeEach(() => {
  vi.clearAllMocks();
});

describe('siteMember.invite', () => {
  it('admin invites an editor and an admin; the email names the role', async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    const caller = createCallerAs(db, 'admin-1');

    await expect(
      caller.siteMember.invite({
        siteId: 'site-1',
        email: 'ed@example.com',
        role: 'EDITOR',
      }),
    ).resolves.toMatchObject({ email: 'ed@example.com', role: 'EDITOR' });
    let data = db.siteInvite.create.mock.calls[0][0].data;
    expect(data.role).toBe('EDITOR');
    expect(data.invitedBy).toBe('admin-1');
    let arg = (sendTransactionalEmail as any).mock.calls[0][0];
    expect(arg.subject).toBe(
      'Ada Admin invited you to edit notes, a Flowershow site',
    );
    let html = await render(arg.react);
    expect(html).toContain('invited you to edit');
    expect(html).toContain('Ada Admin');

    await caller.siteMember.invite({
      siteId: 'site-1',
      email: 'ad@example.com',
      role: 'ADMIN',
    });
    data = db.siteInvite.create.mock.calls[1][0].data;
    expect(data.role).toBe('ADMIN');
    expect(data.invitedBy).toBe('admin-1');
    arg = (sendTransactionalEmail as any).mock.calls[1][0];
    expect(arg.subject).toBe(
      'Ada Admin invited you to help run notes, a Flowershow site',
    );
    html = await render(arg.react);
    expect(html).toContain('invited you to help run');
    expect(html).not.toContain('Olu');
  });

  it('invite defaults to VIEWER and accepts VIEWER and COMMENTER', async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    await createCallerAs(db, 'owner-1').siteMember.invite({
      siteId: 'site-1',
      email: 'ada@example.com',
    });
    expect(db.siteInvite.create.mock.calls[0][0].data.role).toBe('VIEWER');

    // An admin may invite readers too.
    const caller = createCallerAs(db, 'admin-1');
    for (const [i, role] of (['VIEWER', 'COMMENTER'] as const).entries()) {
      await expect(
        caller.siteMember.invite({
          siteId: 'site-1',
          email: `r${i}@example.com`,
          role,
        }),
      ).resolves.toMatchObject({ role });
    }
    expect(
      db.siteInvite.create.mock.calls.map((c: any) => c[0].data.role),
    ).toEqual(['VIEWER', 'VIEWER', 'COMMENTER']);
    const subjects = (sendTransactionalEmail as any).mock.calls.map(
      (c: any) => c[0].subject,
    );
    expect(subjects).toEqual([
      'Olu invited you to view notes, a Flowershow site',
      'Ada Admin invited you to view notes, a Flowershow site',
      'Ada Admin invited you to comment on notes, a Flowershow site',
    ]);

    await expect(
      createCallerAs(db, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'x@example.com',
        role: 'OWNER' as any,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it("normalises the email and refuses the owner's address in any case", async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    await createCallerAs(db, 'owner-1').siteMember.invite({
      siteId: 'site-1',
      email: '  Ada@Example.COM ',
    });
    expect(db.siteInvite.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'ada@example.com',
          tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
      }),
    );
    await expect(
      createCallerAs(db, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'OWNER@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'You already own this site',
    });
  });

  it("an admin inviting the owner's address gets the generic member conflict", async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    await expect(
      createCallerAs(db, 'admin-1').siteMember.invite({
        siteId: 'site-1',
        email: 'OWNER@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message:
        'That person is already a member. Change their role in the list.',
    });
    expect(db.siteInvite.create).not.toHaveBeenCalled();
  });

  it('stores only the hash, sets a 14-day expiry and emails the raw link', async () => {
    const db = makeDb({ site: premium });
    const before = Date.now();
    const res = await createCallerAs(db, 'owner-1').siteMember.invite({
      siteId: 'site-1',
      email: 'ada@example.com',
    });
    expect(
      Math.abs(res.expiresAt.getTime() - (before + INVITE_TTL_MS)),
    ).toBeLessThan(1000);
    const data = db.siteInvite.create.mock.calls[0][0].data;
    expect(Object.keys(data)).not.toContain('token');
    expect(JSON.stringify(data)).not.toContain('fs_inv_');

    expect(sendTransactionalEmail).toHaveBeenCalledTimes(1);
    const arg = (sendTransactionalEmail as any).mock.calls[0][0];
    expect(arg.to).toBe('ada@example.com');
    expect(arg.type).toBe('site_invite');
    expect(arg.subject).toBe(
      'Olu invited you to view notes, a Flowershow site',
    );
    expect(arg.idempotencyKey).toBe('site-invite:inv-1');
    expect(await render(arg.react)).toContain('/invite/fs_inv_');
  });

  it('deletes the invite and throws when the email could not be sent', async () => {
    const db = makeDb({ site: premium });
    (sendTransactionalEmail as any).mockResolvedValueOnce({ sent: false });
    await expect(
      createCallerAs(db, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'TIMEOUT',
      message: "We couldn't send the invite email. Please try again.",
    });
    expect(db.siteInvite.delete).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
    });
  });

  it('editor cannot invite (NOT_FOUND)', async () => {
    const db = makeDb({ site: premium, members: [editor()] });
    await expect(
      createCallerAs(db, 'editor-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      createCallerAs(db, 'stranger').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteInvite.create).not.toHaveBeenCalled();
  });

  it('requires Premium; a lapsed admin is NOT_FOUND', async () => {
    const db = makeDb({ site: lapsedSite, members: [admin()] });
    await expect(
      createCallerAs(db, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Inviting members requires a Premium plan',
    });
    await expect(
      createCallerAs(db, 'admin-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteInvite.create).not.toHaveBeenCalled();
  });

  it('invite refuses an existing member with "Change their role in the list"', async () => {
    const withMember = makeDb({
      site: premium,
      users: [{ email: 'ada@example.com', memberOf: ['site-1'] }],
    });
    await expect(
      createCallerAs(withMember, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
        role: 'ADMIN',
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message:
        'That person is already a member. Change their role in the list.',
    });
    expect(withMember.siteInvite.create).not.toHaveBeenCalled();

    const withInvite = makeDb({
      site: premium,
      invites: [{ id: 'i', email: 'ada@example.com', role: 'EDITOR' }],
    });
    await expect(
      createCallerAs(withInvite, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ADA@example.com',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(withInvite.siteInvite.create).not.toHaveBeenCalled();
  });

  it('invites an existing user who is not a member of this site', async () => {
    const db = makeDb({
      site: premium,
      users: [{ email: 'ada@example.com', memberOf: ['other-site'] }],
    });
    await expect(
      createCallerAs(db, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).resolves.toMatchObject({ email: 'ada@example.com' });
  });

  it('maps a simultaneous duplicate (P2002) to the pending-invite conflict', async () => {
    const db = makeDb({ site: premium });
    db.siteInvite.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    await expect(
      createCallerAs(db, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'That address already has a pending invite',
    });
    expect(sendTransactionalEmail).not.toHaveBeenCalled();
  });

  it('caps the inviter name at 80 characters in the subject and email', async () => {
    const db = makeDb({
      site: premium,
      usersById: { 'owner-1': { ...premium.user, name: 'N'.repeat(200) } },
    });
    await createCallerAs(db, 'owner-1').siteMember.invite({
      siteId: 'site-1',
      email: 'ada@example.com',
    });
    const arg = (sendTransactionalEmail as any).mock.calls[0][0];
    expect(arg.subject).toBe(
      `${'N'.repeat(80)} invited you to view notes, a Flowershow site`,
    );
  });

  it('falls back to the username, then Someone, for the inviter name', async () => {
    const db = makeDb({
      site: premium,
      members: [admin()],
      usersById: { 'admin-1': { name: null, username: 'adaadmin' } },
    });
    await createCallerAs(db, 'admin-1').siteMember.invite({
      siteId: 'site-1',
      email: 'ada@example.com',
    });
    expect((sendTransactionalEmail as any).mock.calls[0][0].subject).toBe(
      'adaadmin invited you to view notes, a Flowershow site',
    );
  });

  it('refuses a 51st member and a 21st pending invite', async () => {
    const roomFor = makeDb({
      site: premium,
      members: Array.from({ length: 49 }, (_, i) => ({ userId: `m${i}` })),
    });
    await expect(
      createCallerAs(roomFor, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).resolves.toMatchObject({ role: 'VIEWER' });

    const members = Array.from({ length: 50 }, (_, i) => ({ userId: `m${i}` }));
    const full = makeDb({ site: premium, members });
    await expect(
      createCallerAs(full, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'This site already has 50 members',
    });

    const invites = Array.from({ length: 20 }, (_, i) => ({
      id: `i${i}`,
      email: `p${i}@example.com`,
    }));
    const manyInvites = makeDb({ site: premium, invites });
    await expect(
      createCallerAs(manyInvites, 'owner-1').siteMember.invite({
        siteId: 'site-1',
        email: 'ada@example.com',
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'This site already has 20 pending invites',
    });
  });

  it('deletes expired invites before counting and checking duplicates', async () => {
    const db = makeDb({ site: premium });
    await createCallerAs(db, 'owner-1').siteMember.invite({
      siteId: 'site-1',
      email: 'ada@example.com',
    });
    expect(db.siteInvite.deleteMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1', expiresAt: { lt: expect.any(Date) } },
    });
    const sweepOrder = db.siteInvite.deleteMany.mock.invocationCallOrder[0];
    expect(sweepOrder).toBeLessThan(
      db.siteInvite.count.mock.invocationCallOrder[0],
    );
    expect(sweepOrder).toBeLessThan(
      db.siteInvite.findFirst.mock.invocationCallOrder[0],
    );
  });
});

describe('siteMember.setRole', () => {
  it('owner sets any member to ADMIN or EDITOR', async () => {
    const db = makeDb({ site: premium, members: [editor(), admin()] });
    const caller = createCallerAs(db, 'owner-1');
    await expect(
      caller.siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'ADMIN',
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteMember.updateMany).toHaveBeenLastCalledWith({
      where: { siteId: 'site-1', userId: 'editor-1', role: 'EDITOR' },
      data: { role: 'ADMIN' },
    });
    await expect(
      caller.siteMember.setRole({
        siteId: 'site-1',
        userId: 'admin-1',
        role: 'EDITOR',
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteMember.updateMany).toHaveBeenLastCalledWith({
      where: { siteId: 'site-1', userId: 'admin-1', role: 'ADMIN' },
      data: { role: 'EDITOR' },
    });
    expect(posthog().capture).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: 'owner-1',
        event: 'site_members_changed',
        properties: expect.objectContaining({
          siteId: 'site-1',
          change: 'role_changed',
          role: 'EDITOR',
        }),
      }),
    );
  });

  it('admin promotes an editor to admin', async () => {
    const db = makeDb({ site: premium, members: [admin(), editor()] });
    await expect(
      createCallerAs(db, 'admin-1').siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'ADMIN',
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteMember.updateMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1', userId: 'editor-1', role: 'EDITOR' },
      data: { role: 'ADMIN' },
    });
  });

  it('admin cannot demote, remove or re-role another admin or themselves', async () => {
    const db = makeDb({
      site: premium,
      members: [admin(), admin('admin-2'), editor()],
    });
    const caller = createCallerAs(db, 'admin-1');
    for (const [userId, role] of [
      ['admin-2', 'EDITOR'],
      ['admin-2', 'ADMIN'],
      ['admin-1', 'EDITOR'],
      ['admin-1', 'ADMIN'],
    ] as const) {
      await expect(
        caller.siteMember.setRole({ siteId: 'site-1', userId, role }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await expect(
      caller.siteMember.setRole({
        siteId: 'site-1',
        userId: 'admin-2',
        role: 'EDITOR',
      }),
    ).rejects.toMatchObject({
      message: "Only the site owner can change an admin's role",
    });
    for (const userId of ['admin-2', 'admin-1']) {
      await expect(
        caller.siteMember.remove({ siteId: 'site-1', userId }),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'Only the site owner can remove an admin',
      });
    }
    expect(db.siteMember.updateMany).not.toHaveBeenCalled();
    expect(db.siteMember.deleteMany).not.toHaveBeenCalled();
  });

  it('setRole on the owner id is NOT_FOUND', async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    for (const caller of ['admin-1', 'owner-1']) {
      await expect(
        createCallerAs(db, caller).siteMember.setRole({
          siteId: 'site-1',
          userId: 'owner-1',
          role: 'EDITOR',
        }),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
        message: 'Not a member of this site',
      });
      await expect(
        createCallerAs(db, caller).siteMember.remove({
          siteId: 'site-1',
          userId: 'owner-1',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(db.siteMember.updateMany).not.toHaveBeenCalled();
    expect(db.siteMember.deleteMany).not.toHaveBeenCalled();
  });

  it('setRole moves a member to VIEWER or COMMENTER; an unknown role is BAD_REQUEST', async () => {
    const db = makeDb({ site: premium, members: [admin(), editor()] });
    for (const role of ['VIEWER', 'COMMENTER'] as const) {
      await createCallerAs(db, 'admin-1').siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role,
      });
    }
    expect(
      db.siteMember.updateMany.mock.calls.map((c: any) => c[0].data.role),
    ).toEqual(['VIEWER', 'COMMENTER']);
    await expect(
      createCallerAs(db, 'owner-1').siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'OWNER' as any,
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('editors and strangers cannot set roles (NOT_FOUND)', async () => {
    const db = makeDb({ site: premium, members: [editor(), editor('ed-2')] });
    for (const caller of ['editor-1', 'stranger']) {
      await expect(
        createCallerAs(db, caller).siteMember.setRole({
          siteId: 'site-1',
          userId: 'ed-2',
          role: 'ADMIN',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(db.siteMember.updateMany).not.toHaveBeenCalled();
  });

  it("setRole and remove re-read the caller's role in the same serializable transaction as the write", async () => {
    for (const run of [
      (c: any) =>
        c.siteMember.setRole({
          siteId: 'site-1',
          userId: 'editor-1',
          role: 'ADMIN',
        }),
      (c: any) => c.siteMember.remove({ siteId: 'site-1', userId: 'editor-1' }),
    ]) {
      vi.clearAllMocks();
      const db = makeDb({ site: premium, members: [admin(), editor()] });
      await expect(run(createCallerAs(db, 'admin-1'))).resolves.toEqual({
        ok: true,
      });
      expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'Serializable',
      });
      const txStart = db.$transaction.mock.invocationCallOrder[0];
      // Every read of the caller's role happens inside the transaction.
      for (const order of db.site.findUnique.mock.invocationCallOrder) {
        expect(order).toBeGreaterThan(txStart);
      }
      const write = [
        ...db.siteMember.updateMany.mock.invocationCallOrder,
        ...db.siteMember.deleteMany.mock.invocationCallOrder,
      ];
      expect(write).toHaveLength(1);
      expect(write[0]).toBeGreaterThan(txStart);
    }
  });

  it('a concurrent change to the caller or target (serialization failure) is a CONFLICT', async () => {
    const db = makeDb({ site: premium, members: [admin(), editor()] });
    db.$transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('serialize', {
        code: 'P2034',
        clientVersion: 'x',
      }),
    );
    const caller = createCallerAs(db, 'admin-1');
    await expect(
      caller.siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'ADMIN',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      caller.siteMember.remove({ siteId: 'site-1', userId: 'editor-1' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(posthog().capture).not.toHaveBeenCalled();
  });

  it('setRole refuses when the target changed role meanwhile', async () => {
    const db = makeDb({ site: premium, members: [admin(), editor()] });
    db.siteMember.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      createCallerAs(db, 'admin-1').siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'ADMIN',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(posthog().capture).not.toHaveBeenCalled();
  });
});

describe('siteMember.revokeInvite / remove / leave', () => {
  it('owner manages members on a lapsed site', async () => {
    const db = makeDb({
      site: lapsedSite,
      members: [admin(), editor()],
      invites: [{ id: 'inv-9', email: 'x@example.com', role: 'ADMIN' }],
    });
    const owner = createCallerAs(db, 'owner-1');
    await expect(
      owner.siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'ADMIN',
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      owner.siteMember.revokeInvite({ siteId: 'site-1', inviteId: 'inv-9' }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteInvite.deleteMany).toHaveBeenCalledWith({
      where: { id: 'inv-9', siteId: 'site-1' },
    });
    await expect(
      owner.siteMember.remove({ siteId: 'site-1', userId: 'admin-1' }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteMember.deleteMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1', userId: 'admin-1', role: 'ADMIN' },
    });
    expect(posthog().capture).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: 'owner-1',
        event: 'site_members_changed',
        properties: expect.objectContaining({
          siteId: 'site-1',
          change: 'removed',
        }),
      }),
    );

    vi.clearAllMocks();
    const lapsedAdmin = createCallerAs(db, 'admin-1');
    await expect(
      lapsedAdmin.siteMember.setRole({
        siteId: 'site-1',
        userId: 'editor-1',
        role: 'ADMIN',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      lapsedAdmin.siteMember.remove({ siteId: 'site-1', userId: 'editor-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      lapsedAdmin.siteMember.revokeInvite({
        siteId: 'site-1',
        inviteId: 'inv-9',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteMember.updateMany).not.toHaveBeenCalled();
    expect(db.siteMember.deleteMany).not.toHaveBeenCalled();
    expect(db.siteInvite.deleteMany).not.toHaveBeenCalled();
  });

  it('admin revokes an editor invite but not an admin invite', async () => {
    const db = makeDb({
      site: premium,
      members: [admin()],
      invites: [
        { id: 'inv-e', email: 'e@example.com', role: 'EDITOR' },
        { id: 'inv-a', email: 'a@example.com', role: 'ADMIN' },
      ],
    });
    const caller = createCallerAs(db, 'admin-1');
    await expect(
      caller.siteMember.revokeInvite({ siteId: 'site-1', inviteId: 'inv-e' }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteInvite.deleteMany).toHaveBeenCalledWith({
      where: { id: 'inv-e', siteId: 'site-1' },
    });
    await expect(
      caller.siteMember.revokeInvite({ siteId: 'site-1', inviteId: 'inv-a' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.siteInvite.deleteMany).toHaveBeenCalledTimes(1);
  });

  it('revoking an unknown invite is a no-op', async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    await expect(
      createCallerAs(db, 'admin-1').siteMember.revokeInvite({
        siteId: 'site-1',
        inviteId: 'nope',
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteInvite.deleteMany).not.toHaveBeenCalled();
  });

  it('admin removes an editor', async () => {
    const db = makeDb({ site: premium, members: [admin(), editor()] });
    await expect(
      createCallerAs(db, 'admin-1').siteMember.remove({
        siteId: 'site-1',
        userId: 'editor-1',
      }),
    ).resolves.toEqual({ ok: true });
    expect(db.siteMember.deleteMany).toHaveBeenCalledWith({
      where: { siteId: 'site-1', userId: 'editor-1', role: 'EDITOR' },
    });
  });

  it('remove of a non-member is NOT_FOUND', async () => {
    const db = makeDb({ site: premium, members: [admin()] });
    await expect(
      createCallerAs(db, 'owner-1').siteMember.remove({
        siteId: 'site-1',
        userId: 'nobody',
      }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Not a member of this site',
    });
  });

  it('editor cannot remove or revoke (NOT_FOUND)', async () => {
    const db = makeDb({
      site: premium,
      members: [editor(), editor('ed-2')],
      invites: [{ id: 'inv-1', email: 'x@example.com', role: 'EDITOR' }],
    });
    const caller = createCallerAs(db, 'editor-1');
    await expect(
      caller.siteMember.remove({ siteId: 'site-1', userId: 'ed-2' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      caller.siteMember.revokeInvite({ siteId: 'site-1', inviteId: 'inv-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteMember.deleteMany).not.toHaveBeenCalled();
    expect(db.siteInvite.deleteMany).not.toHaveBeenCalled();
  });

  it('a stranger cannot remove or revoke', async () => {
    const db = makeDb({ site: premium, members: [editor()] });
    await expect(
      createCallerAs(db, 'stranger').siteMember.remove({
        siteId: 'site-1',
        userId: 'editor-1',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteMember.deleteMany).not.toHaveBeenCalled();
  });

  it('any member can leave, even on a FREE site', async () => {
    for (const member of [editor('m-1'), admin('m-1')]) {
      const db = makeDb({ site: lapsedSite, members: [member] });
      await expect(
        createCallerAs(db, 'm-1').siteMember.leave({ siteId: 'site-1' }),
      ).resolves.toEqual({ ok: true });
      expect(db.siteMember.deleteMany).toHaveBeenCalledWith({
        where: { siteId: 'site-1', userId: 'm-1' },
      });
    }
  });

  it('a non-member (and the owner) cannot leave', async () => {
    const db = makeDb({ site: premium, members: [editor()] });
    await expect(
      createCallerAs(db, 'stranger').siteMember.leave({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      createCallerAs(db, 'owner-1').siteMember.leave({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteMember.deleteMany).not.toHaveBeenCalled();
  });
});

describe('siteMember.myRole', () => {
  it("returns the caller's role, lapsed included; NOT_FOUND with no role", async () => {
    const db = makeDb({ site: premium, members: [admin(), editor()] });
    for (const [id, role] of [
      ['owner-1', 'owner'],
      ['admin-1', 'admin'],
      ['editor-1', 'editor'],
    ] as const) {
      await expect(
        createCallerAs(db, id).siteMember.myRole({ siteId: 'site-1' }),
      ).resolves.toEqual({ role });
    }
    const lapsed = makeDb({ site: lapsedSite, members: [admin()] });
    await expect(
      createCallerAs(lapsed, 'admin-1').siteMember.myRole({ siteId: 'site-1' }),
    ).resolves.toEqual({ role: 'lapsed' });
    await expect(
      createCallerAs(db, 'stranger').siteMember.myRole({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      createCallerAs(makeDb({ site: null }), 'owner-1').siteMember.myRole({
        siteId: 'x',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('siteMember.list', () => {
  it('list is admin-only and returns roles and invite roles', async () => {
    const db = makeDb({
      site: premium,
      members: [admin(), editor()],
      invites: [
        {
          id: 'i1',
          email: 'p@example.com',
          role: 'EDITOR',
          invitedBy: 'admin-1',
          expiresAt: new Date(),
          createdAt: new Date(),
        },
      ],
    });
    const asAdmin = await createCallerAs(db, 'admin-1').siteMember.list({
      siteId: 'site-1',
    });
    expect(asAdmin.role).toBe('admin');
    expect(asAdmin.owner).toEqual({ username: 'olu' });
    expect(asAdmin.members.map((m) => [m.userId, m.role, m.email])).toEqual([
      ['admin-1', 'ADMIN', 'admin-1@example.com'],
      ['editor-1', 'EDITOR', 'editor-1@example.com'],
    ]);
    expect(asAdmin.invites).toEqual([
      expect.objectContaining({
        id: 'i1',
        role: 'EDITOR',
        invitedBy: 'admin-1',
      }),
    ]);
    expect(db.siteInvite.deleteMany).toHaveBeenCalled();

    const asOwner = await createCallerAs(db, 'owner-1').siteMember.list({
      siteId: 'site-1',
    });
    expect(asOwner.role).toBe('owner');
    expect(asOwner.invites).toHaveLength(1);

    await expect(
      createCallerAs(db, 'editor-1').siteMember.list({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a removed member, a lapsed admin and a missing site', async () => {
    const removed = makeDb({ site: premium, members: [] });
    await expect(
      createCallerAs(removed, 'admin-1').siteMember.list({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const lapsed = makeDb({ site: lapsedSite, members: [admin()] });
    await expect(
      createCallerAs(lapsed, 'admin-1').siteMember.list({ siteId: 'site-1' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      createCallerAs(lapsed, 'owner-1').siteMember.list({ siteId: 'site-1' }),
    ).resolves.toMatchObject({ role: 'owner' });

    const missing = makeDb({ site: null });
    await expect(
      createCallerAs(missing, 'owner-1').siteMember.list({ siteId: 'x' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('SiteInviteEmail', () => {
  it('renders inviter, site name, accept url and the 14-day expiry', async () => {
    const html = await render(
      SiteInviteEmail({
        inviterName: 'Olu',
        projectName: 'notes',
        role: 'EDITOR',
        acceptUrl: 'https://cloud.example.com/invite/fs_inv_abc',
      }),
    );
    expect(html).toContain('Olu');
    expect(html).toContain('notes');
    expect(html).toContain('https://cloud.example.com/invite/fs_inv_abc');
    expect(html).toContain('Accept invite');
    expect(html).toContain('14 days');
    expect(html).toContain('to edit a site');
    expect(html).toContain('You can publish your own site too, free.');
    expect(html).toContain('href="https://flowershow.app"');
  });

  it('says "help run" for an admin invite', async () => {
    const html = await render(
      SiteInviteEmail({
        inviterName: 'Olu',
        projectName: 'notes',
        role: 'ADMIN',
        acceptUrl: 'https://cloud.example.com/invite/fs_inv_abc',
      }),
    );
    expect(html).toContain('to help run a site');
    expect(html).toContain('invited you to help run');
    expect(html).not.toContain('invited you to edit');
  });

  it('SiteInviteEmail says "view" for a viewer and "comment on" for a commenter', async () => {
    const html = (role: 'VIEWER' | 'COMMENTER') =>
      render(
        SiteInviteEmail({
          inviterName: 'Olu',
          projectName: 'notes',
          role,
          acceptUrl: 'https://cloud.example.com/invite/fs_inv_abc',
        }),
      );
    const viewer = await html('VIEWER');
    expect(viewer).toContain('to view a site');
    expect(viewer).toContain('invited you to view');
    const commenter = await html('COMMENTER');
    expect(commenter).toContain('to comment on a site');
    expect(commenter).toContain('invited you to comment on');
    expect(siteInviteSubject('Ada', 'notes', 'COMMENTER')).toBe(
      'Ada invited you to comment on notes, a Flowershow site',
    );
    expect(commenter).toContain('notes</strong>, a Flowershow site');
    expect(siteInviteVerb('VIEWER')).toBe('view');
    expect(siteInviteVerb('COMMENTER')).toBe('comment on');
    expect(siteInviteVerb('EDITOR')).toBe('edit');
    expect(siteInviteVerb('ADMIN')).toBe('help run');
  });

  it('does not turn markdown in user-controlled names into links', async () => {
    const html = await render(
      SiteInviteEmail({
        inviterName: 'Evil [x](http://e)',
        projectName: 'p [y](http://e)',
        role: 'EDITOR',
        acceptUrl: 'https://cloud.example.com/invite/fs_inv_abc',
      }),
    );
    expect(html).not.toContain('href="http://e"');
    expect(html).toContain('Evil');
  });
});

const token = 'fs_inv_abc';
const SITE_URL = 'http://notes.test.localhost';
const invite = (o = {}) => ({
  id: 'inv-1',
  siteId: 'site-1',
  email: 'ada@example.com',
  role: 'EDITOR',
  tokenHash: hashInviteToken(token),
  expiresAt: new Date(Date.now() + 86400000),
  invitedBy: 'owner-1',
  site: premium,
  ...o,
});
const ada = {
  email: 'Ada@Example.com',
  emailVerified: new Date(),
  accounts: [],
};

describe('siteMember.accept', () => {
  it('accept copies the invite role to the member row', async () => {
    for (const role of ['EDITOR', 'ADMIN']) {
      const db = makeDb({
        site: premium,
        members: [admin()],
        invites: [invite({ role, invitedBy: 'admin-1' })],
        me: ada,
      });
      await createCallerAs(db, 'ada-1').siteMember.accept({ token });
      expect(db.siteMember.create.mock.calls[0][0].data).toEqual({
        siteId: 'site-1',
        userId: 'ada-1',
        role,
        invitedBy: 'admin-1',
      });
    }
  });

  it('accept matches emails case-insensitively and creates the member in one transaction', async () => {
    const db = makeDb({ site: premium, invites: [invite()], me: ada });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).resolves.toEqual({
      siteId: 'site-1',
      access: 'editor',
      siteUrl: SITE_URL,
    });
    expect(db.$transaction).toHaveBeenCalled();
    expect(db.siteMember.create).toHaveBeenCalledWith({
      data: {
        siteId: 'site-1',
        userId: 'ada-1',
        role: 'EDITOR',
        invitedBy: 'owner-1',
      },
    });
    expect(db.siteInvite.delete).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
    });
    // The re-read by id and the writes happen inside the transaction.
    const txStart = db.$transaction.mock.invocationCallOrder[0];
    const reRead = db.siteInvite.findUnique.mock.calls.findIndex(
      ([arg]: any) => arg.where.id === 'inv-1',
    );
    expect(reRead).toBeGreaterThanOrEqual(0);
    expect(
      db.siteInvite.findUnique.mock.invocationCallOrder[reRead],
    ).toBeGreaterThan(txStart);
    expect(posthog().capture).toHaveBeenCalledWith(
      expect.objectContaining({
        distinctId: 'owner-1',
        event: 'site_members_changed',
        properties: expect.objectContaining({
          siteId: 'site-1',
          change: 'joined',
        }),
      }),
    );
  });

  it('a wrong-email token holder cannot delete an invite whose inviter lost access', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite({ role: 'ADMIN', invitedBy: 'admin-1' })],
      me: { ...ada, email: 'eve@example.com' },
    });
    await expect(
      createCallerAs(db, 'eve-1').siteMember.accept({ token }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'This invite was sent to a different email address',
    });
    await expect(
      createCallerAs(db, 'eve-1').siteMember.getInvite({ token }),
    ).resolves.toMatchObject({ state: 'email_mismatch' });
    expect(db.siteInvite.delete).not.toHaveBeenCalled();
    expect(db.siteMember.create).not.toHaveBeenCalled();
  });

  it('refuses an invite whose inviter is no longer an admin', async () => {
    for (const [inviterRows, role] of [
      [[editor('admin-1')], 'ADMIN'],
      [[editor('admin-1')], 'EDITOR'],
      [[], 'ADMIN'],
    ] as const) {
      const db = makeDb({
        site: premium,
        members: [...inviterRows],
        invites: [invite({ role, invitedBy: 'admin-1' })],
        me: ada,
      });
      await expect(
        createCallerAs(db, 'ada-1').siteMember.accept({ token }),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'This invite is no longer valid. Ask for a new invite.',
      });
      expect(db.siteInvite.delete).toHaveBeenCalledWith({
        where: { id: 'inv-1' },
      });
      expect(db.siteMember.create).not.toHaveBeenCalled();
      vi.clearAllMocks();
    }
  });

  it('accepts a migrated invite sent by the owner (role ADMIN)', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite({ role: 'ADMIN', invitedBy: 'owner-1' })],
      me: ada,
    });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).resolves.toEqual({
      siteId: 'site-1',
      access: 'admin',
      siteUrl: SITE_URL,
    });
    expect(db.siteMember.create.mock.calls[0][0].data.role).toBe('ADMIN');
  });

  it('accept returns the site URL; readers are sent to the site, editors to history, admins to settings', async () => {
    const landing: string[] = [];
    for (const role of ['VIEWER', 'COMMENTER', 'EDITOR', 'ADMIN']) {
      const db = makeDb({
        site: premium,
        invites: [invite({ role })],
        me: ada,
      });
      const res = await createCallerAs(db, 'ada-1').siteMember.accept({
        token,
      });
      expect(res.siteUrl).toBe(SITE_URL);
      landing.push(inviteLanding(res));
    }
    expect(landing).toEqual([
      SITE_URL,
      SITE_URL,
      '/site/site-1/history',
      '/site/site-1/settings',
    ]);
    // A custom domain is used only once it is live; before that it may point anywhere.
    for (const [liveAt, siteUrl] of [
      [new Date('2026-01-01'), 'http://notes.example.com'],
      [null, SITE_URL],
    ] as const) {
      const custom = {
        ...premium,
        customDomain: 'notes.example.com',
        customDomainLiveAt: liveAt,
      };
      const db = makeDb({
        site: custom,
        invites: [invite({ role: 'VIEWER', site: custom })],
        me: ada,
      });
      await expect(
        createCallerAs(db, 'ada-1').siteMember.accept({ token }),
      ).resolves.toMatchObject({ siteUrl });
    }

    const pending = makeDb({
      site: premium,
      invites: [invite({ role: 'ADMIN' })],
      me: ada,
    });
    await expect(
      createCallerAs(pending, 'ada-1').siteMember.acceptPending({
        inviteId: 'inv-1',
      }),
    ).resolves.toEqual({
      siteId: 'site-1',
      access: 'admin',
      siteUrl: SITE_URL,
    });
  });

  it.each([
    [
      'an untrusted email',
      {
        me: { ...ada, emailVerified: null, accounts: [{ provider: 'github' }] },
      },
      'FORBIDDEN',
    ],
    [
      'a linked Google account with no verified email',
      {
        me: { ...ada, emailVerified: null, accounts: [{ provider: 'google' }] },
      },
      'FORBIDDEN',
    ],
    [
      'a different email',
      { me: { ...ada, email: 'eve@example.com' } },
      'FORBIDDEN',
    ],
    ['a user with no email', { me: { ...ada, email: null } }, 'FORBIDDEN'],
    [
      'an expired invite',
      { invites: [invite({ expiresAt: new Date(Date.now() - 1000) })] },
      'NOT_FOUND',
    ],
    [
      'a lapsed site',
      {
        site: lapsedSite,
        invites: [invite({ site: lapsedSite })],
      },
      'FORBIDDEN',
    ],
    [
      'an inviter who lost access',
      { invites: [invite({ invitedBy: 'gone-1' })] },
      'FORBIDDEN',
    ],
    [
      'the owner',
      { callerId: 'owner-1', me: { ...ada, email: 'ada@example.com' } },
      'BAD_REQUEST',
    ],
    ['a full site', { memberCount: 50 }, 'FORBIDDEN'],
  ])('accept refuses %s', async (_l, o, code) => {
    const db = makeDb({
      site: premium,
      invites: [invite()],
      me: ada,
      ...(o as any),
    });
    await expect(
      createCallerAs(db, (o as any).callerId ?? 'ada-1').siteMember.accept({
        token,
      }),
    ).rejects.toMatchObject({ code });
    expect(db.siteMember.create).not.toHaveBeenCalled();
  });

  it('accept runs serializable, so concurrent accepts cannot overshoot the cap; an abort is CONFLICT', async () => {
    const db = makeDb({ site: premium, invites: [invite()], me: ada });
    await createCallerAs(db, 'ada-1').siteMember.accept({ token });
    expect(db.$transaction.mock.calls[0][1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });

    const aborted = makeDb({ site: premium, invites: [invite()], me: ada });
    aborted.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('serialization failure', {
        code: 'P2034',
        clientVersion: 'test',
      }),
    );
    await expect(
      createCallerAs(aborted, 'ada-1').siteMember.accept({ token }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('accept refuses a full site with a members message', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite()],
      me: ada,
      memberCount: 50,
    });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).rejects.toMatchObject({ message: 'This site already has 50 members' });
  });

  it('accept deletes an expired invite and the delete is not rolled back', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite({ expiresAt: new Date(Date.now() - 1000) })],
      me: ada,
    });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'This invite has expired',
    });
    expect(db.siteInvite.delete).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
    });
  });

  it('accept refuses a token whose invite was revoked and re-sent', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite({ tokenHash: hashInviteToken('fs_inv_new') })],
      me: ada,
    });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.siteMember.create).not.toHaveBeenCalled();
  });

  it('accept refuses when the invite is gone by the time the transaction runs', async () => {
    const db = makeDb({ site: premium, invites: [invite()], me: ada });
    const original = db.siteInvite.findUnique.getMockImplementation();
    db.siteInvite.findUnique.mockImplementation(async (arg: any) =>
      arg.where.id ? null : original(arg),
    );
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Invite not found' });
    expect(db.siteMember.create).not.toHaveBeenCalled();
  });

  it('accept by an existing member drops the invite and succeeds without a second row', async () => {
    const db = makeDb({
      site: premium,
      members: [admin('ada-1')],
      invites: [invite()],
      me: ada,
    });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.accept({ token }),
    ).resolves.toEqual({
      siteId: 'site-1',
      access: 'admin',
      siteUrl: SITE_URL,
    });
    expect(db.siteMember.create).not.toHaveBeenCalled();
    expect(db.siteInvite.delete).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
    });
  });
});

describe('siteMember.getInvite', () => {
  it('getInvite names the invited address on a mismatch, and nothing for an unknown token', async () => {
    const mismatch = makeDb({
      site: premium,
      invites: [invite()],
      me: { ...ada, email: 'eve@example.com' },
    });
    await expect(
      createCallerAs(mismatch, 'eve-1').siteMember.getInvite({ token }),
    ).resolves.toEqual({
      state: 'email_mismatch',
      siteId: 'site-1',
      projectName: 'notes',
      ownerUsername: 'olu',
      inviterName: 'Olu',
      role: 'EDITOR',
      invitedEmail: 'ada@example.com',
    });

    const unknown = makeDb({ site: premium, invites: [invite()], me: ada });
    await expect(
      createCallerAs(unknown, 'ada-1').siteMember.getInvite({
        token: 'fs_inv_other',
      }),
    ).resolves.toEqual({ state: 'not_found' });
  });

  it('getInvite links an existing member to their landing: the site for a reader', async () => {
    for (const [role, landing] of [
      ['VIEWER', SITE_URL],
      ['EDITOR', '/site/site-1/history'],
    ]) {
      const db = makeDb({
        site: premium,
        members: [{ userId: 'ada-1', role }],
        invites: [invite()],
        me: ada,
      });
      await expect(
        createCallerAs(db, 'ada-1').siteMember.getInvite({ token }),
      ).resolves.toMatchObject({ state: 'already_member', landing });
    }
  });

  it('getInvite maps each check to a state and never writes', async () => {
    const cases: Array<[any, string, string]> = [
      [{}, 'ada-1', 'ok'],
      [
        { invites: [invite({ expiresAt: new Date(Date.now() - 1) })] },
        'ada-1',
        'expired',
      ],
      [{ invites: [invite({ site: lapsedSite })] }, 'ada-1', 'lapsed'],
      [
        { invites: [invite({ role: 'ADMIN', invitedBy: 'admin-1' })] },
        'ada-1',
        'inviter_lost_access',
      ],
      [{}, 'owner-1', 'owner'],
      [{ me: { ...ada, emailVerified: null } }, 'ada-1', 'email_untrusted'],
      [{ members: [{ userId: 'ada-1' }] }, 'ada-1', 'already_member'],
    ];
    for (const [o, callerId, state] of cases) {
      const db = makeDb({ site: premium, invites: [invite()], me: ada, ...o });
      const res = await createCallerAs(db, callerId).siteMember.getInvite({
        token,
      });
      expect(res.state).toBe(state);
      expect(res.role).toBe(o.invites?.[0]?.role ?? 'EDITOR');
      if (state === 'email_untrusted') {
        expect(res.invitedEmail).toBe('ada@example.com');
      } else {
        expect(res).not.toHaveProperty('invitedEmail');
      }
      expect(db.siteMember.create).not.toHaveBeenCalled();
      expect(db.siteInvite.delete).not.toHaveBeenCalled();
      expect(db.siteInvite.deleteMany).not.toHaveBeenCalled();
      expect(db.$transaction).not.toHaveBeenCalled();
    }
  });
});

describe('siteMember.pendingForMe / acceptPending', () => {
  it('pendingForMe lists invites only for a trusted email', async () => {
    const untrusted = makeDb({
      site: premium,
      invites: [invite()],
      me: { ...ada, emailVerified: null },
    });
    await expect(
      createCallerAs(untrusted, 'ada-1').siteMember.pendingForMe(),
    ).resolves.toEqual([]);
    expect(untrusted.siteInvite.findMany).not.toHaveBeenCalled();

    const trusted = makeDb({
      site: premium,
      invites: [invite({ role: 'ADMIN' })],
      me: ada,
    });
    await expect(
      createCallerAs(trusted, 'ada-1').siteMember.pendingForMe(),
    ).resolves.toEqual([
      {
        id: 'inv-1',
        siteId: 'site-1',
        projectName: 'notes',
        ownerUsername: 'olu',
        inviterName: 'Olu',
        role: 'ADMIN',
      },
    ]);
    const where = trusted.siteInvite.findMany.mock.calls[0][0].where;
    expect(where.email).toBe('ada@example.com');
    expect(where.expiresAt.gt).toBeInstanceOf(Date);
  });

  it('pendingForMe uses isPaid and hides invites whose inviter lost access', async () => {
    const other = { ...premium, id: 'site-2', projectName: 'other' };
    const free = { ...premium, id: 'site-3', plan: 'FREE' as const };
    const db = makeDb({
      site: premium,
      // admin-1 is an admin on site-1 only; on site-2 an editor.
      members: [admin(), { ...editor('admin-1'), siteId: 'site-2' }],
      invites: [
        invite({ id: 'ok-owner' }),
        invite({ id: 'ok-admin', role: 'COMMENTER', invitedBy: 'admin-1' }),
        invite({
          id: 'lost',
          siteId: 'site-2',
          site: other,
          invitedBy: 'admin-1',
        }),
        invite({ id: 'gone', invitedBy: 'gone-1' }),
        invite({ id: 'unpaid', siteId: 'site-3', site: free }),
      ],
      me: ada,
    });
    const rows = await createCallerAs(db, 'ada-1').siteMember.pendingForMe();
    expect(rows.map((r) => r.id)).toEqual(['ok-owner', 'ok-admin']);
    // The plan is checked with isPaid after the query, not a plan literal.
    const where = db.siteInvite.findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty('site');
  });

  it('getInvite and pendingForMe name the inviter, not the owner', async () => {
    const db = makeDb({
      site: premium,
      members: [admin()],
      invites: [invite({ role: 'VIEWER', invitedBy: 'admin-1' })],
      me: ada,
    });
    const caller = createCallerAs(db, 'ada-1');
    await expect(caller.siteMember.getInvite({ token })).resolves.toMatchObject(
      {
        state: 'ok',
        ownerUsername: 'olu',
        inviterName: 'Ada Admin',
        role: 'VIEWER',
      },
    );
    await expect(caller.siteMember.pendingForMe()).resolves.toMatchObject([
      { id: 'inv-1', inviterName: 'Ada Admin', role: 'VIEWER' },
    ]);

    // No name: the username.
    const noName = makeDb({
      site: premium,
      members: [admin()],
      invites: [invite({ invitedBy: 'admin-1' })],
      usersById: { 'admin-1': { name: null, username: 'adaadmin' } },
      me: ada,
    });
    await expect(
      createCallerAs(noName, 'ada-1').siteMember.getInvite({ token }),
    ).resolves.toMatchObject({ inviterName: 'adaadmin' });

    // The inviter's account is gone: name the owner, not "Someone".
    const gone = makeDb({
      site: premium,
      invites: [invite({ invitedBy: 'gone-1' })],
      me: ada,
    });
    await expect(
      createCallerAs(gone, 'ada-1').siteMember.getInvite({ token }),
    ).resolves.toMatchObject({ inviterName: 'olu' });
  });

  it('pendingForMe returns [] for a linked Google account with no verified email', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite()],
      me: { ...ada, emailVerified: null, accounts: [{ provider: 'google' }] },
    });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.pendingForMe(),
    ).resolves.toEqual([]);
    expect(db.siteInvite.findMany).not.toHaveBeenCalled();
  });

  it("acceptPending accepts the caller's own invite through the shared transaction", async () => {
    const db = makeDb({ site: premium, invites: [invite()], me: ada });
    await expect(
      createCallerAs(db, 'ada-1').siteMember.acceptPending({
        inviteId: 'inv-1',
      }),
    ).resolves.toEqual({
      siteId: 'site-1',
      access: 'editor',
      siteUrl: SITE_URL,
    });
    expect(db.$transaction).toHaveBeenCalled();
    expect(db.siteMember.create).toHaveBeenCalledTimes(1);
  });

  it('acceptPending refuses an invite addressed to someone else', async () => {
    const db = makeDb({
      site: premium,
      invites: [invite()],
      me: { ...ada, email: 'eve@example.com' },
    });
    await expect(
      createCallerAs(db, 'eve-1').siteMember.acceptPending({
        inviteId: 'inv-1',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(db.siteMember.create).not.toHaveBeenCalled();
  });
});
