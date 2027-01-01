import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getById, list, billingStatus, paid, featureOn } = vi.hoisted(() => ({
  billingStatus: vi.fn(),
  paid: vi.fn(),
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
    stripe: { getSiteBillingStatus: { query: billingStatus } },
  },
}));
vi.mock('@/lib/entitlements', () => ({
  getEntitlements: () => ({ isPaid: paid() }),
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
  paid.mockReturnValue(true);
  billingStatus.mockReset().mockResolvedValue({ siteCount: 3 });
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
      upgrade: { href: '/site/site-1/settings#billing' },
    });
    featureOn.add('PasswordProtection').add('InvitedReaders');
    expect(await propsOf(ReadAccessForm)).toEqual({
      siteId: 'site-1',
      features: { password: true, invited: true },
      upgrade: { href: '/site/site-1/settings#billing' },
    });
  });

  it('counts the sites only for a prompt, and does without if that fails', async () => {
    await propsOf(MembersPanel);
    expect(billingStatus).not.toHaveBeenCalled();

    paid.mockReturnValue(false);
    expect(await propsOf(MembersPanel)).toMatchObject({
      isPremium: false,
      upgrade: { siteCount: 3 },
    });
    billingStatus.mockRejectedValue(new Error('down'));
    expect(await propsOf(MembersPanel)).toMatchObject({
      upgrade: { href: '/site/site-1/settings#billing', siteCount: undefined },
    });
  });

  it('gives an admin no Billing link: only the owner has that section', async () => {
    list.mockResolvedValue({ role: 'admin', owner: {}, members: [] });
    expect(await propsOf(ReadAccessForm)).toHaveProperty('upgrade', undefined);
    expect(await propsOf(MembersPanel)).toHaveProperty('upgrade', undefined);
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
