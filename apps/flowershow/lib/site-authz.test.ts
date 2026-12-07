import type { SiteMemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  canAdminSite,
  canCommentOnSite,
  canManageMember,
  canPublishToSite,
  canReadSite,
  dashboardSitePath,
  INVITABLE_ROLES,
  inviteWithinCeiling,
  isSiteOwner,
  memberAccess,
  PUBLISH_ROLES,
  restRole,
  roleAllows,
  siteAuthzSelect,
  siteRole,
} from './site-authz';

const site = (
  plan: 'FREE' | 'PREMIUM',
  members: Array<[string, SiteMemberRole]> = [],
) => ({
  userId: 'owner-1',
  plan,
  members: members.map(([userId, role]) => ({ userId, role })),
});

describe('siteRole', () => {
  it.each([
    ['owner, FREE', 'owner-1', site('FREE'), 'owner'],
    ['owner, PREMIUM', 'owner-1', site('PREMIUM', [['a', 'ADMIN']]), 'owner'],
    ['admin, PREMIUM', 'a', site('PREMIUM', [['a', 'ADMIN']]), 'admin'],
    ['editor, PREMIUM', 'e', site('PREMIUM', [['e', 'EDITOR']]), 'editor'],
    [
      'commenter, PREMIUM',
      'c',
      site('PREMIUM', [['c', 'COMMENTER']]),
      'commenter',
    ],
    ['viewer, PREMIUM', 'v', site('PREMIUM', [['v', 'VIEWER']]), 'viewer'],
    ['admin, FREE (lapsed)', 'a', site('FREE', [['a', 'ADMIN']]), 'lapsed'],
    ['editor, FREE (lapsed)', 'e', site('FREE', [['e', 'EDITOR']]), 'lapsed'],
    ['viewer, FREE (lapsed)', 'v', site('FREE', [['v', 'VIEWER']]), 'lapsed'],
    ['stranger', 'x', site('PREMIUM', [['a', 'ADMIN']]), null],
    ['removed member', 'a', site('PREMIUM'), null],
  ] as const)('%s', (_l, uid, s, expected) => {
    expect(siteRole(uid, s)).toBe(expected);
  });

  it('returns null for a missing user or site', () => {
    expect(siteRole(undefined, site('PREMIUM'))).toBeNull();
    expect(siteRole(null, site('PREMIUM'))).toBeNull();
    expect(
      siteRole('', {
        userId: '',
        plan: 'PREMIUM',
        members: [{ userId: '', role: 'ADMIN' }],
      }),
    ).toBeNull();
    expect(siteRole('owner-1', null)).toBeNull();
    expect(siteRole('owner-1', undefined)).toBeNull();
  });
});

describe('roleAllows', () => {
  it.each([
    ['owner', true, true, true, true],
    ['admin', true, true, true, true],
    ['editor', true, true, true, false],
    ['commenter', true, true, false, false],
    ['viewer', true, false, false, false],
    ['lapsed', false, false, false, false],
    [null, false, false, false, false],
    [undefined, false, false, false, false],
  ] as const)('roleAllows(%s)', (role, read, comment, publish, admin) => {
    expect(roleAllows(role, 'read')).toBe(read);
    expect(roleAllows(role, 'comment')).toBe(comment);
    expect(roleAllows(role, 'publish')).toBe(publish);
    expect(roleAllows(role, 'admin')).toBe(admin);
  });
});

describe('predicates', () => {
  const s = site('PREMIUM', [
    ['a', 'ADMIN'],
    ['e', 'EDITOR'],
    ['c', 'COMMENTER'],
    ['v', 'VIEWER'],
  ]);
  it.each([
    ['owner-1', true, true, true, true],
    ['a', true, true, true, true],
    ['e', true, true, true, false],
    ['c', true, true, false, false],
    ['v', true, false, false, false],
    ['x', false, false, false, false],
  ] as const)('%s', (uid, read, comment, publish, admin) => {
    expect(canReadSite(uid, s)).toBe(read);
    expect(canCommentOnSite(uid, s)).toBe(comment);
    expect(canPublishToSite(uid, s)).toBe(publish);
    expect(canAdminSite(uid, s)).toBe(admin);
  });
  it('a lapsed admin may do nothing; the owner of a FREE site may do everything', () => {
    const free = site('FREE', [['a', 'ADMIN']]);
    expect(canReadSite('a', free)).toBe(false);
    expect(canCommentOnSite('a', free)).toBe(false);
    expect(canPublishToSite('a', free)).toBe(false);
    expect(canAdminSite('a', free)).toBe(false);
    expect(canAdminSite('owner-1', free)).toBe(true);
    expect(canPublishToSite('owner-1', free)).toBe(true);
  });
  it('denies a missing user or site', () => {
    expect(canPublishToSite(undefined, s)).toBe(false);
    expect(canPublishToSite(null, s)).toBe(false);
    expect(canAdminSite('owner-1', null)).toBe(false);
    expect(canReadSite('owner-1', undefined)).toBe(false);
  });
});

describe('isSiteOwner', () => {
  it('allows the owner and denies others', () => {
    expect(isSiteOwner('owner-1', site('FREE'))).toBe(true);
    expect(isSiteOwner('someone-else', site('FREE'))).toBe(false);
  });
  it('is false for an admin, even on PREMIUM', () => {
    expect(isSiteOwner('a', site('PREMIUM', [['a', 'ADMIN']]))).toBe(false);
  });
  it('denies missing user or site', () => {
    expect(isSiteOwner(undefined, site('FREE'))).toBe(false);
    expect(isSiteOwner('', { userId: '' })).toBe(false);
    expect(isSiteOwner('owner-1', null)).toBe(false);
  });
});

describe('memberAccess', () => {
  it('maps each stored role to its access level', () => {
    expect(memberAccess('ADMIN')).toBe('admin');
    expect(memberAccess('EDITOR')).toBe('editor');
    expect(memberAccess('COMMENTER')).toBe('commenter');
    expect(memberAccess('VIEWER')).toBe('viewer');
  });
});

describe('role constants', () => {
  it('PUBLISH_ROLES are ADMIN and EDITOR', () => {
    expect(PUBLISH_ROLES).toEqual(['ADMIN', 'EDITOR']);
  });
  it('INVITABLE_ROLES are every member role, lowest first', () => {
    expect(INVITABLE_ROLES).toEqual(['VIEWER', 'COMMENTER', 'EDITOR', 'ADMIN']);
  });
});

describe('canManageMember', () => {
  it('owner manages anyone; admin only below admin, up to admin', () => {
    expect(canManageMember('owner', 'ADMIN', 'EDITOR')).toBe(true);
    expect(canManageMember('owner', 'ADMIN')).toBe(true);
    expect(canManageMember('admin', 'EDITOR', 'ADMIN')).toBe(true);
    expect(canManageMember('admin', 'EDITOR')).toBe(true);
    expect(canManageMember('admin', 'ADMIN', 'EDITOR')).toBe(false);
    expect(canManageMember('admin', 'ADMIN')).toBe(false);
    expect(canManageMember('editor', 'VIEWER', 'EDITOR')).toBe(false);
    expect(canManageMember('lapsed', 'EDITOR')).toBe(false);
  });
  it('admin manages viewers and commenters, up to admin', () => {
    expect(canManageMember('admin', 'VIEWER', 'COMMENTER')).toBe(true);
    expect(canManageMember('admin', 'COMMENTER', 'ADMIN')).toBe(true);
    expect(canManageMember('admin', 'VIEWER')).toBe(true);
  });
  it('nobody below admin manages anyone', () => {
    for (const actor of [
      'editor',
      'commenter',
      'viewer',
      'lapsed',
      null,
    ] as const) {
      expect(canManageMember(actor, 'VIEWER')).toBe(false);
      expect(canManageMember(actor, 'VIEWER', 'VIEWER')).toBe(false);
    }
  });
});

describe('inviteWithinCeiling', () => {
  it('owner and admin may invite up to admin; nobody else may invite', () => {
    expect(inviteWithinCeiling('owner', 'ADMIN')).toBe(true);
    expect(inviteWithinCeiling('admin', 'ADMIN')).toBe(true);
    expect(inviteWithinCeiling('admin', 'EDITOR')).toBe(true);
    expect(inviteWithinCeiling('editor', 'EDITOR')).toBe(false);
    expect(inviteWithinCeiling('commenter', 'VIEWER')).toBe(false);
    expect(inviteWithinCeiling('viewer', 'VIEWER')).toBe(false);
    expect(inviteWithinCeiling('lapsed', 'EDITOR')).toBe(false);
    expect(inviteWithinCeiling(null, 'EDITOR')).toBe(false);
  });
});

describe('restRole', () => {
  it('keeps released fl clients safe', () => {
    for (const r of ['admin', 'editor', 'commenter', 'viewer'] as const)
      expect(restRole(r)).toBe('editor');
    expect(restRole('owner')).toBe('owner');
  });
});

describe('dashboardSitePath', () => {
  it('settings for owners and admins, history for editors', () => {
    expect(dashboardSitePath('s1', 'owner')).toBe('/site/s1/settings');
    expect(dashboardSitePath('s1', 'admin')).toBe('/site/s1/settings');
    expect(dashboardSitePath('s1', 'editor')).toBe('/site/s1/history');
  });
});

describe('siteAuthzSelect', () => {
  it("loads plan, planSource and the caller's role only", () => {
    expect(siteAuthzSelect('u1')).toEqual({
      userId: true,
      plan: true,
      planSource: true,
      members: {
        where: { userId: 'u1' },
        select: { userId: true, role: true },
      },
    });
  });
});

describe('PUBLISH_ROLES', () => {
  it('is exactly the stored roles whose access allows publishing', () => {
    const all: SiteMemberRole[] = ['VIEWER', 'COMMENTER', 'EDITOR', 'ADMIN'];
    const publishing = all.filter((r) =>
      roleAllows(memberAccess(r), 'publish'),
    );
    expect([...PUBLISH_ROLES].sort()).toEqual([...publishing].sort());
  });
});
