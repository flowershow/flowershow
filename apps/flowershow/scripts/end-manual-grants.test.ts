import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: {} }));

vi.mock('@/server/db', () => ({
  default: {
    site: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
    },
  },
}));

vi.mock('@/lib/site-plans', () => ({ reconcileUserSitePlans: vi.fn() }));
vi.mock('@/lib/otel-logger', () => ({ flushLogs: vi.fn() }));

import { reconcileUserSitePlans } from '@/lib/site-plans';
import prisma from '@/server/db';
import { endGrant, run } from './end-manual-grants';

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

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.site.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.site.count).mockResolvedValue(0);
  vi.mocked(reconcileUserSitePlans).mockResolvedValue({ changed: [] });
  // Only the two selected fields matter here, not a whole Site row.
  vi.mocked(prisma.site.findUnique).mockResolvedValue({
    plan: 'FREE',
    planSource: null,
  } as never);
});

describe('endGrant', () => {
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

  it('says so when the date changed while the site was being ended', async () => {
    vi.mocked(prisma.site.updateMany)
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    expect(await endGrant(granted)).toMatch(/date changed meanwhile/);
  });

  it('keeps the date of a site granted again while it was being ended', async () => {
    vi.mocked(prisma.site.findUnique).mockResolvedValue({
      plan: 'PREMIUM',
      planSource: 'MANUAL',
    } as never);

    expect(await endGrant(granted)).toMatch(/granted again meanwhile/);

    expect(writes()).toEqual([flip]);
  });
});

describe('run', () => {
  const GRACE_MS = 4 * 24 * 60 * 60 * 1000;
  const dueAt = endsAt.getTime() + GRACE_MS;
  const listed = (...ids: string[]) =>
    vi
      .mocked(prisma.site.findMany)
      .mockResolvedValue(ids.map((id) => ({ ...granted, id })) as never);

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    process.exitCode = undefined;
  });

  it('writes nothing in a dry run', async () => {
    listed('site-1');

    await run(false, dueAt);

    // Temporary sites stay out: the reconciler would never finish them.
    expect(prisma.site.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { manualGrantEndsAt: { not: null }, isTemporary: false },
      }),
    );
    expect(prisma.site.updateMany).not.toHaveBeenCalled();
    expect(reconcileUserSitePlans).not.toHaveBeenCalled();
  });

  it('ends a grant once its date is 4 days past, not a moment before', async () => {
    listed('site-1');

    await run(true, dueAt - 1);
    expect(prisma.site.updateMany).not.toHaveBeenCalled();

    await run(true, dueAt);
    expect(writes()).toEqual([flip, clearDate]);
  });

  it('goes on to the next site when one fails, and exits non-zero', async () => {
    listed('site-1', 'site-2');
    vi.mocked(reconcileUserSitePlans).mockRejectedValueOnce(
      new Error('db down'),
    );

    await run(true, dueAt);

    expect(console.log).toHaveBeenCalledWith(
      expect.stringMatching(/^site-1 .*FAILED: db down$/),
    );
    expect(console.log).toHaveBeenCalledWith(
      expect.stringMatching(/^site-2 .*ended, now FREE\/-$/),
    );
    expect(process.exitCode).toBe(1);
  });

  it('counts the manual grants that have no end date', async () => {
    listed();
    vi.mocked(prisma.site.count).mockResolvedValue(3);

    await run(false, dueAt);

    expect(console.log).toHaveBeenCalledWith(
      'Manual grants with no end date (they never end): 3',
    );
  });
});
