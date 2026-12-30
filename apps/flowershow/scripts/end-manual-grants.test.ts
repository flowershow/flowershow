import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: {} }));

vi.mock('@/server/db', () => ({
  default: { site: { updateMany: vi.fn(), findUnique: vi.fn() } },
}));

vi.mock('@/lib/site-plans', () => ({ reconcileUserSitePlans: vi.fn() }));

import { reconcileUserSitePlans } from '@/lib/site-plans';
import prisma from '@/server/db';
import { endGrant } from './end-manual-grants';

const endsAt = new Date('2027-12-30T00:00:00Z');
const granted = {
  id: 'site-1',
  userId: 'user-1',
  plan: 'PREMIUM',
  planSource: 'MANUAL',
  manualGrantEndsAt: endsAt,
} as const;

const flip = {
  where: {
    id: 'site-1',
    plan: 'PREMIUM',
    planSource: 'MANUAL',
    manualGrantEndsAt: endsAt,
  },
  data: { planSource: 'SITE' },
};
const clearDate = {
  where: { id: 'site-1', manualGrantEndsAt: endsAt },
  data: { manualGrantEndsAt: null },
};

// The writes endGrant made, in order.
const writes = () =>
  vi.mocked(prisma.site.updateMany).mock.calls.map(([args]) => args);

describe('endGrant', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(reconcileUserSitePlans).mockResolvedValue({ changed: [] });
    // Only the two selected fields matter here, not a whole Site row.
    vi.mocked(prisma.site.findUnique).mockResolvedValue({
      plan: 'FREE',
      planSource: null,
    } as never);
  });

  it('hands the site to the reconciler and clears the date', async () => {
    expect(await endGrant(granted)).toBe('ended, now FREE/-');

    expect(writes()).toEqual([flip, clearDate]);
    expect(reconcileUserSitePlans).toHaveBeenCalledWith('user-1');
  });

  it('leaves a grant alone when its date changed after it was read', async () => {
    // The admin's new date no longer matches the one in the where clause.
    vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 0 });

    expect(await endGrant(granted)).toBe('changed since it was read, skipped');

    expect(writes()).toEqual([flip]);
    expect(reconcileUserSitePlans).not.toHaveBeenCalled();
  });

  it('keeps the date when the reconciler fails, so the next run finishes', async () => {
    vi.mocked(reconcileUserSitePlans).mockRejectedValue(new Error('db down'));

    await expect(endGrant(granted)).rejects.toThrow('db down');

    expect(writes()).toEqual([flip]);
  });

  it('finishes a site an earlier run left half ended', async () => {
    await endGrant({ ...granted, planSource: 'SITE' });

    expect(reconcileUserSitePlans).toHaveBeenCalledWith('user-1');
    expect(writes()).toEqual([clearDate]);
  });
});
