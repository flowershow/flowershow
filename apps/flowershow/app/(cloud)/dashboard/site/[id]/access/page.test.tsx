import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getById, list, featureOn } = vi.hoisted(() => ({
  getById: vi.fn(),
  list: vi.fn(),
  featureOn: new Set<string>(),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/trpc/server', () => ({
  api: {
    site: { getById: { query: getById } },
    siteMember: { list: { query: list } },
  },
}));
vi.mock('@/lib/entitlements', () => ({
  getEntitlements: () => ({ isPaid: true }),
}));
vi.mock('@/lib/feature-flags', () => ({
  Feature: {
    PasswordProtection: 'PasswordProtection',
    InvitedReaders: 'InvitedReaders',
  },
  isFeatureEnabled: (feature: string) => featureOn.has(feature),
}));
vi.mock('@/components/dashboard/members-panel', () => ({
  default: () => null,
}));
vi.mock('@/components/dashboard/form/read-access-form', () => ({
  default: () => null,
}));

import ReadAccessForm from '@/components/dashboard/form/read-access-form';
import MembersPanel from '@/components/dashboard/members-panel';
import SiteAccessPage from './page';

async function propsOf(type: unknown) {
  const tree = (await SiteAccessPage({
    params: Promise.resolve({ id: 'site-1' }),
  })) as ReactElement<{ children: ReactElement[] }>;
  return tree.props.children.find((c) => c.type === type)?.props;
}

beforeEach(() => {
  featureOn.clear();
  getById.mockResolvedValue({ id: 'site-1', privacyMode: 'PUBLIC' });
  list.mockResolvedValue({
    role: 'owner',
    owner: {},
    members: [],
    invites: [],
  });
});

describe('site access page', () => {
  it('passes the feature flags to Everyone else', async () => {
    expect(await propsOf(ReadAccessForm)).toEqual({
      siteId: 'site-1',
      features: { password: false, invited: false },
      upgradeHref: '/site/site-1/settings#billing',
    });
    featureOn.add('PasswordProtection').add('InvitedReaders');
    expect(await propsOf(ReadAccessForm)).toEqual({
      siteId: 'site-1',
      features: { password: true, invited: true },
      upgradeHref: '/site/site-1/settings#billing',
    });
  });

  it('gives an admin no Billing link: only the owner has that section', async () => {
    list.mockResolvedValue({ role: 'admin', owner: {}, members: [] });
    expect(await propsOf(ReadAccessForm)).toHaveProperty(
      'upgradeHref',
      undefined,
    );
    expect(await propsOf(MembersPanel)).toHaveProperty(
      'upgradeHref',
      undefined,
    );
  });

  it.each([
    ['PUBLIC', 'EDITOR', false],
    ['PASSWORD', 'EDITOR', true],
    ['MEMBERS', 'VIEWER', false],
  ])(
    '%s: invites start at %s, password known to the list: %s',
    async (privacyMode, defaultInviteRole, hasPassword) => {
      getById.mockResolvedValue({ id: 'site-1', privacyMode });
      expect(await propsOf(MembersPanel)).toMatchObject({
        defaultInviteRole,
        hasPassword,
      });
    },
  );
});
