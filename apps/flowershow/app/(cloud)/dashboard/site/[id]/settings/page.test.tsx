import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { enabled, featureOn, q } = vi.hoisted(() => ({
  enabled: vi.fn(),
  featureOn: new Set<string>(),
  q: {
    myRole: vi.fn(),
    getById: vi.fn(),
    getDbConfig: vi.fn(),
    getSiteSubscription: vi.fn(),
    getBundleInfo: vi.fn(),
    getSiteBillingStatus: vi.fn(),
  },
}));

vi.mock('@/lib/account-plans', () => ({
  accountPlansEnabled: () => enabled(),
}));
vi.mock('@/lib/feature-flags', () => ({
  Feature: {
    PasswordProtection: 'PasswordProtection',
    InvitedReaders: 'InvitedReaders',
  },
  isFeatureEnabled: (f: string) => featureOn.has(f),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/trpc/server', () => ({
  api: {
    site: {
      getById: { query: q.getById },
      getDbConfig: { query: q.getDbConfig },
    },
    stripe: {
      getSiteSubscription: { query: q.getSiteSubscription },
      getBundleInfo: { query: q.getBundleInfo },
      getSiteBillingStatus: { query: q.getSiteBillingStatus },
    },
    siteMember: {
      myRole: { query: q.myRole },
    },
    github: { listInstallations: { query: vi.fn() } },
  },
}));

// Marker components so the rendered tree can be searched by type.
vi.mock('@/components/dashboard/billing', () => ({ default: () => null }));
vi.mock('@/components/dashboard/form', () => ({ default: () => null }));
vi.mock('@/components/dashboard/form/delete-site-form', () => ({
  default: () => null,
}));
vi.mock('@/components/dashboard/form/github-connection-form', () => ({
  default: () => null,
}));
vi.mock('@/components/dashboard/form/image-upload-form', () => ({
  default: () => null,
}));
vi.mock('@/components/dashboard/form/repo-access-lost-form', () => ({
  default: () => null,
}));
vi.mock('@/components/dashboard/json-form', () => ({ default: () => null }));
vi.mock('@/components/dashboard/settings-nav', () => ({ default: () => null }));

import Billing from '@/components/dashboard/billing';
import Form from '@/components/dashboard/form';
import ImageUploadForm from '@/components/dashboard/form/image-upload-form';
import SiteSettingsPage from './page';

function findAll(node: unknown, type: unknown, out: ReactElement[] = []) {
  if (Array.isArray(node)) node.forEach((n) => findAll(n, type, out));
  else if (node && typeof node === 'object' && 'props' in node) {
    const el = node as ReactElement<{ children?: unknown }>;
    if (el.type === type) out.push(el);
    findAll(el.props.children, type, out);
  }
  return out;
}

const live = {
  activeSiteCount: 0,
  prices: { month: { amount: 111, currency: 'USD' }, year: null },
  tiers: [],
  nextSiteDiscountPercent: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  featureOn.clear();
  q.myRole.mockResolvedValue({ role: 'owner' });
  q.getById.mockResolvedValue({ id: 'site-1', plan: 'FREE' });
  q.getDbConfig.mockResolvedValue(null);
  q.getSiteSubscription.mockResolvedValue(null);
  q.getBundleInfo.mockResolvedValue(live);
  q.getSiteBillingStatus.mockResolvedValue({
    planSource: null,
    accountPlan: null,
  });
});

describe('site settings page billing data', () => {
  it.each([true, false])(
    'always fetches live bundle info and passes it on (flag %s)',
    async (flag) => {
      enabled.mockReturnValue(flag);
      const tree = await SiteSettingsPage({
        params: Promise.resolve({ id: 'site-1' }),
      });
      expect(q.getBundleInfo).toHaveBeenCalledTimes(1);
      const [billing] = findAll(tree, Billing);
      expect(billing?.props).toMatchObject({
        bundleInfo: live,
        accountPlansEnabled: flag,
        sitePlan: 'FREE',
      });
    },
  );

  it('does not fetch the billing status while account plans are dark', async () => {
    enabled.mockReturnValue(false);
    await SiteSettingsPage({ params: Promise.resolve({ id: 'site-1' }) });
    expect(q.getSiteBillingStatus).not.toHaveBeenCalled();
  });
});

describe('site settings page access', () => {
  it.each(['editor', 'lapsed'])('%s gets notFound', async (role) => {
    q.myRole.mockResolvedValue({ role });
    await expect(
      SiteSettingsPage({ params: Promise.resolve({ id: 'site-1' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(q.getDbConfig).not.toHaveBeenCalled();
  });

  it('an admin sees settings without owner-only billing calls', async () => {
    enabled.mockReturnValue(true);
    q.myRole.mockResolvedValue({ role: 'admin' });
    await SiteSettingsPage({ params: Promise.resolve({ id: 'site-1' }) });
    expect(q.getDbConfig).toHaveBeenCalled();
    expect(q.getSiteSubscription).not.toHaveBeenCalled();
  });
});

describe('site settings page locked settings', () => {
  const lockedForms = async (role: string) => {
    enabled.mockReturnValue(true);
    q.myRole.mockResolvedValue({ role });
    const tree = await SiteSettingsPage({
      params: Promise.resolve({ id: 'site-1' }),
    });
    const locked = [...findAll(tree, Form), ...findAll(tree, ImageUploadForm)]
      .map((el) => el.props as Record<string, unknown>)
      .filter((props) => props.disabled);
    return {
      premium: locked.filter((props) => !props.disabledLabel),
      other: locked.filter((props) => props.disabledLabel),
    };
  };

  it('link the owner to Billing, except the one that needs GitHub', async () => {
    const { premium, other } = await lockedForms('owner');
    expect(premium).toHaveLength(6);
    for (const props of premium)
      expect(props.upgrade).toMatchObject({ href: '#billing' });
    expect(other.map((props) => props.disabledLabel)).toEqual([
      'Requires GitHub integration',
    ]);
    expect(other[0]?.upgrade).toBeUndefined();
  });

  it('do not link an admin, who has no Billing section', async () => {
    const { premium } = await lockedForms('admin');
    expect(premium.length).toBeGreaterThan(0);
    for (const props of premium) expect(props.upgrade).toBeUndefined();
  });
});
