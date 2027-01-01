import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Suspense } from 'react';
import CreateSiteButton from '@/components/dashboard/create-site-button';
import DashboardEmptyState from '@/components/dashboard/dashboard-empty-state';
import FirstSiteCard from '@/components/dashboard/first-site-card';
import InviteBanner from '@/components/dashboard/invite-banner';
import { planLine, suggestsUnlimited } from '@/components/dashboard/plan-line';
import SiteCard from '@/components/dashboard/site-card';
import { UpgradeLink } from '@/components/dashboard/upgrade-prompt';
import { accountPlansEnabled, accountPriceId } from '@/lib/account-plans';
import { perMonthAmount } from '@/lib/price-display';
import {
  type BlobCounts,
  cardPeople,
  getPeopleBySite,
  loadBlobCountsBySite,
} from '@/lib/site-analytics/people-by-site';
import { roleAllows } from '@/lib/site-authz';
import {
  getCoveringAccountPlan,
  reconcileOnDashboardVisit,
} from '@/lib/site-plans';
import { getPriceAmount } from '@/lib/stripe-prices';
import type { DashboardSite } from '@/server/api/routers/user';
import { getSession } from '@/server/auth';
import { api } from '@/trpc/server';

const planLinkClass =
  'font-medium text-stone-900 underline underline-offset-2 dark:text-zinc-100';

type CardNumbers = Promise<
  [Record<string, number> | null, Record<string, BlobCounts>]
>;

/** What Unlimited costs, added to the plan line once Stripe answers. */
async function UnlimitedPrice() {
  const priceId = accountPriceId('UNLIMITED', 'year');
  const price = priceId && (await getPriceAmount(priceId));
  return price
    ? ` for ${perMonthAmount(price, 'year')} a month, billed yearly`
    : null;
}

/** A site card whose people line fills in once the numbers arrive. */
async function SiteCardWithPeople({
  site,
  numbers,
}: {
  site: DashboardSite;
  numbers: CardNumbers;
}) {
  const [people, counts] = await numbers;
  return (
    <SiteCard data={site} people={cardPeople(site, counts[site.id], people)} />
  );
}

function SiteCards({
  sites,
  numbers,
}: {
  sites: DashboardSite[];
  numbers: CardNumbers;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {sites.map((site) => (
        <Suspense key={site.id} fallback={<SiteCard data={site} />}>
          <SiteCardWithPeople site={site} numbers={numbers} />
        </Suspense>
      ))}
    </div>
  );
}

export default async function AllSites() {
  const session = await getSession();
  if (!session) {
    redirect('/login');
  }

  // Before loading sites, so a plan granted in the DB shows on this visit.
  await reconcileOnDashboardVisit(session.user.id);
  const [sites, accountPlan] = await Promise.all([
    api.user.getSites.query({}),
    getCoveringAccountPlan(session.user.id),
  ]);
  const owned = sites.filter((s) => s.role === 'owner');
  const shared = sites.filter((s) => s.role !== 'owner');
  // Reader numbers are analytics, which only admins and the owner may see.
  const ids = sites
    .filter((s) => !s.lapsed && roleAllows(s.role, 'admin'))
    .map((s) => s.id);
  // Not awaited: the grid renders now and the people lines stream in.
  // Neither call throws.
  const numbers: CardNumbers = Promise.all([
    ids.length === 0 ? Promise.resolve(null) : getPeopleBySite(ids),
    ids.length === 0 ? Promise.resolve({}) : loadBlobCountsBySite(ids),
  ]);
  const plan =
    owned.length > 0
      ? planLine(accountPlan, owned, accountPlansEnabled())
      : null;

  return (
    <div className="h-full flex flex-col space-y-6">
      <InviteBanner />
      {sites.length === 0 ? (
        <DashboardEmptyState />
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4 pt-6">
            <div className="space-y-1">
              <h1 className="font-dashboard-heading text-2xl">Your sites</h1>
              {plan && (
                <p
                  data-testid="plan-line"
                  className="text-sm text-stone-600 dark:text-zinc-400"
                >
                  {plan.text}
                  {plan.cta && (
                    <>
                      {' · '}
                      {plan.cta.plan ? (
                        <UpgradeLink
                          href={plan.cta.href}
                          prompt={{
                            source: 'dashboard_plan_line',
                            plan: plan.cta.plan,
                            siteCount: owned.length,
                          }}
                          className={planLinkClass}
                        >
                          {plan.cta.label}
                          {plan.cta.plan === 'UNLIMITED' &&
                            suggestsUnlimited(owned) && (
                              <Suspense fallback={null}>
                                <UnlimitedPrice />
                              </Suspense>
                            )}{' '}
                          →
                        </UpgradeLink>
                      ) : (
                        <Link href={plan.cta.href} className={planLinkClass}>
                          {plan.cta.label} →
                        </Link>
                      )}
                    </>
                  )}
                </p>
              )}
            </div>
            {owned.length > 0 && <CreateSiteButton />}
          </div>
          {owned.length > 0 ? (
            <SiteCards sites={owned} numbers={numbers} />
          ) : (
            <FirstSiteCard />
          )}
          {shared.length > 0 && (
            <>
              <h2 className="my-0 text-lg font-semibold">Shared with me</h2>
              <SiteCards sites={shared} numbers={numbers} />
            </>
          )}
        </>
      )}
    </div>
  );
}
