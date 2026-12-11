import type {
  AccountPlan,
  Plan,
  PlanSource,
  Prisma,
  SubscriptionStatus,
} from '@prisma/client';
import { env } from '@/env.mjs';
import { removeDomainAndVariantFromVercelProject } from '@/lib/domains';
import { PLAN_LIMITS } from '@/lib/entitlements';
import { log, SeverityNumber } from '@/lib/otel-logger';
import { getSiteStorageBytes } from '@/lib/storage-limits';
import prisma from '@/server/db';
import {
  isCoveringAccountStatus,
  isLiveSiteStatus,
  isManualSite,
} from './account-plans';

export type SitePlanInput = {
  id: string;
  plan: Plan;
  planSource: PlanSource | null;
  siteSubscriptionStatus: SubscriptionStatus | null;
};

export type AccountPlanInput = { status: SubscriptionStatus } | null;

export type SitePlanTarget = {
  id: string;
  plan: Plan;
  planSource: PlanSource | null;
};

/**
 * Decide each site's plan from the account's state. Pure: returns a target for
 * every input site, in input order. Precedence: MANUAL > live site subscription
 * (SITE) > covered by a live account plan (ACCOUNT) > FREE. Every account plan
 * covers every site the account owns.
 */
export function computeSitePlans(
  sites: SitePlanInput[],
  account: AccountPlanInput,
): SitePlanTarget[] {
  const covering = account !== null && isCoveringAccountStatus(account.status);
  return sites.map((site): SitePlanTarget => {
    const { id } = site;
    if (isManualSite(site)) {
      return { id, plan: site.plan, planSource: site.planSource };
    }
    if (
      site.siteSubscriptionStatus !== null &&
      isLiveSiteStatus(site.siteSubscriptionStatus)
    ) {
      return { id, plan: 'PREMIUM', planSource: 'SITE' };
    }
    if (covering) return { id, plan: 'PREMIUM', planSource: 'ACCOUNT' };
    return { id, plan: 'FREE', planSource: null };
  });
}

/**
 * Lapse teardown for one site, as one write conditional on the plan and source
 * the caller read (so a concurrent admin grant wins): FREE, custom domain
 * cleared, and a storage allowance so a site over the Free cap can keep
 * publishing edits. Password protection is kept (the access gate is
 * plan-independent): never touches privacyMode, accessPasswordHash or
 * tokenVersion. Returns whether the write happened.
 *
 * Only after the write does the domain leave Vercel (production only). A
 * Vercel failure is logged, not thrown: the DB is already consistent and an
 * orphaned Vercel domain is the lesser harm.
 */
export async function downgradeSiteToFree(
  site: DowngradeSite,
  expected: { plan: Plan; planSource: PlanSource | null },
): Promise<boolean> {
  const written = await writeSiteDowngrade(prisma, site, expected);
  if (written && site.customDomain) {
    await removeDowngradedDomain(site.id, site.customDomain);
  }
  return written;
}

type DowngradeSite = {
  id: string;
  customDomain: string | null;
  storageAllowanceBytes: bigint | null;
};

// The DB half of downgradeSiteToFree, so it can run inside a transaction.
async function writeSiteDowngrade(
  db: Prisma.TransactionClient,
  site: DowngradeSite,
  expected: { plan: Plan; planSource: PlanSource | null },
): Promise<boolean> {
  const totalBytes = await getSiteStorageBytes(site.id);
  let storageAllowanceBytes: bigint | undefined;
  if (totalBytes > PLAN_LIMITS.FREE.siteHardBytes) {
    const needed = BigInt(Math.ceil((totalBytes * 11) / 10));
    const existing = site.storageAllowanceBytes ?? BigInt(0);
    storageAllowanceBytes = needed > existing ? needed : existing;
  }

  const { count } = await db.site.updateMany({
    where: {
      id: site.id,
      plan: expected.plan,
      planSource: expected.planSource,
    },
    data: {
      plan: 'FREE',
      planSource: null,
      ...(site.customDomain && {
        customDomain: null,
        customDomainLiveAt: null,
      }),
      ...(storageAllowanceBytes !== undefined && { storageAllowanceBytes }),
    },
  });
  return count === 1;
}

async function removeDowngradedDomain(
  siteId: string,
  domain: string,
): Promise<void> {
  if (env.NEXT_PUBLIC_VERCEL_ENV !== 'production') return;
  try {
    await removeDomainAndVariantFromVercelProject(domain);
  } catch (error) {
    log('Vercel domain removal on downgrade failed', SeverityNumber.ERROR, {
      siteId,
      domain,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The one writer of Site.plan in billing code. Loads the user's sites and
 * account plan, computes each site's plan and writes the rows that differ.
 *
 * Each write is conditional on the plan and source we read, so a concurrent
 * admin grant or a second webhook wins the race; a lost race is skipped (the
 * winner's reconcile, or the admin, decides that site). PREMIUM to FREE goes
 * through the same conditional write as downgradeSiteToFree.
 *
 * The read and the writes run in one transaction holding the user row lock,
 * so concurrent reconciles for one user run one at a time. Vercel domains are
 * removed after commit.
 */
export async function reconcileUserSitePlans(
  userId: string,
): Promise<{ changed: SitePlanTarget[] }> {
  const removedDomains: { siteId: string; domain: string }[] = [];
  const changed = await prisma.$transaction(
    async (tx) => {
      // The user row always exists, unlike the account subscription (a
      // granted plan has none).
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      return reconcileLocked(tx, userId, removedDomains);
    },
    { timeout: 15_000 },
  );
  for (const { siteId, domain } of removedDomains) {
    await removeDowngradedDomain(siteId, domain);
  }
  return { changed };
}

async function reconcileLocked(
  tx: Prisma.TransactionClient,
  userId: string,
  removedDomains: { siteId: string; domain: string }[],
): Promise<SitePlanTarget[]> {
  // Sequential: an interactive transaction has one connection.
  const sites = await tx.site.findMany({
    where: { userId, isTemporary: false },
    select: {
      id: true,
      plan: true,
      planSource: true,
      customDomain: true,
      storageAllowanceBytes: true,
      subscription: { select: { status: true } },
    },
  });
  const subscription = await tx.accountSubscription.findUnique({
    where: { userId },
    select: { status: true },
  });
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { accountPlanGrant: true },
  });
  // A plan granted by hand covers like a live subscription, whatever Stripe says.
  const account: AccountPlanInput = user?.accountPlanGrant
    ? { status: 'active' }
    : subscription;

  const targets = computeSitePlans(
    sites.map((s) => ({
      id: s.id,
      plan: s.plan,
      planSource: s.planSource,
      siteSubscriptionStatus: s.subscription?.status ?? null,
    })),
    account,
  );

  const changed: SitePlanTarget[] = [];
  for (const [i, target] of targets.entries()) {
    const site = sites[i]!;
    if (site.plan === target.plan && site.planSource === target.planSource) {
      continue;
    }
    const expected = { plan: site.plan, planSource: site.planSource };
    let written: boolean;
    if (site.plan === 'PREMIUM' && target.plan === 'FREE') {
      written = await writeSiteDowngrade(tx, site, expected);
      if (written && site.customDomain) {
        removedDomains.push({ siteId: site.id, domain: site.customDomain });
      }
    } else {
      const { count } = await tx.site.updateMany({
        where: { id: site.id, ...expected },
        data: { plan: target.plan, planSource: target.planSource },
      });
      written = count === 1;
    }
    if (written) changed.push(target);
  }
  return changed;
}

/**
 * After a site is created or claimed: put it on the account plan, if any.
 * Never throws, so site creation never fails because of billing.
 */
export async function reconcileAfterSiteChange(
  userId: string,
  siteId: string,
): Promise<void> {
  try {
    const [account, user] = await Promise.all([
      prisma.accountSubscription.findUnique({
        where: { userId },
        select: { id: true },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: { accountPlanGrant: true },
      }),
    ]);
    if (!account && !user?.accountPlanGrant) return;
    await reconcileUserSitePlans(userId);
  } catch (error) {
    log('Site plan reconcile after site change failed', SeverityNumber.ERROR, {
      userId,
      siteId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * A granted plan is set by hand in the DB, so no webhook fires: apply a grant,
 * or its removal, when the owner next opens the dashboard. One cheap read when
 * there is nothing to do. Never throws, so the dashboard always renders.
 */
export async function reconcileOnDashboardVisit(userId: string): Promise<void> {
  try {
    const [user, subscription, accountSites] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId },
        select: { accountPlanGrant: true },
      }),
      prisma.accountSubscription.findUnique({
        where: { userId },
        select: { status: true },
      }),
      prisma.site.count({
        where: { userId, planSource: 'ACCOUNT', isTemporary: false },
      }),
    ]);
    if (!user?.accountPlanGrant) {
      // Nothing granted to remove, or a paid plan whose webhooks keep sites right.
      if (accountSites === 0) return;
      if (subscription && isCoveringAccountStatus(subscription.status)) return;
    }
    await reconcileUserSitePlans(userId);
  } catch (error) {
    log('Site plan reconcile on dashboard visit failed', SeverityNumber.ERROR, {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The account plan that covers this user's sites, if any: a covering paid
 * plan first (so it is the one shown and managed), then a granted one.
 */
export async function getCoveringAccountPlan(
  userId: string,
): Promise<AccountPlan | null> {
  const [account, user] = await Promise.all([
    prisma.accountSubscription.findUnique({
      where: { userId },
      select: { plan: true, status: true },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { accountPlanGrant: true },
    }),
  ]);
  if (account && isCoveringAccountStatus(account.status)) return account.plan;
  return user?.accountPlanGrant ?? null;
}
