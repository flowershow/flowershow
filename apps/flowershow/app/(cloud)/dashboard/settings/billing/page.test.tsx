import { describe, expect, it, vi } from 'vitest';

const { enabled, query } = vi.hoisted(() => ({
  enabled: vi.fn(),
  query: vi.fn(),
}));
vi.mock('@/lib/account-plans', () => ({
  accountPlansEnabled: () => enabled(),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock('@/trpc/server', () => ({
  api: { stripe: { getAccountPlan: { query } } },
}));
vi.mock('@/components/dashboard/account-billing', () => ({
  default: () => null,
}));

import BillingPage from './page';

describe('account billing page', () => {
  it('goes to the dashboard while account plans are disabled', async () => {
    enabled.mockReturnValue(false);
    await expect(BillingPage()).rejects.toThrow('REDIRECT /');
    expect(query).not.toHaveBeenCalled();
  });

  it('loads the plan when enabled', async () => {
    enabled.mockReturnValue(true);
    query.mockResolvedValue({ siteCount: 0 });
    await BillingPage();
    expect(query).toHaveBeenCalled();
  });
});
