'use client';

import type { inferRouterOutputs } from '@trpc/server';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import posthog from 'posthog-js';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { comparePlans } from '@/lib/plan-choice';
import { formatAmount, formatVisits } from '@/lib/price-display';
import type { AppRouter } from '@/server/api/root';
import { api } from '@/trpc/react';
import { LoadingButton } from './loading-button';
import {
  IntervalToggle,
  PlanCard,
  PREMIUM_BLURB,
  SupportNote,
  unlimitedScope,
  useResetOnReturn,
} from './plan-card';
import { usePromptShown } from './upgrade-prompt';

export type AccountPlanData =
  inferRouterOutputs<AppRouter>['stripe']['getAccountPlan'];

type Plan = 'UNLIMITED' | 'ULTRA';
type Interval = 'month' | 'year';

const formatDate = (date: Date | string) =>
  new Date(date).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });

const PLAN_NAME: Record<Plan, string> = {
  UNLIMITED: 'Unlimited',
  ULTRA: 'Ultra',
};

const PLAN_BLURB: Record<Plan, (visits: string) => string> = {
  UNLIMITED: (visits) =>
    `Every site on Premium · up to ${visits} visits a month`,
  ULTRA: (visits) =>
    `Every site on Premium · up to ${visits} visits a month · priority email support`,
};

// After checkout Stripe can redirect before the webhook lands; refresh until
// the plan shows up rather than offering the buy cards again.
const ACTIVATING_POLL_MS = 2000;
const ACTIVATING_MAX_POLLS = 15;

export default function AccountBilling({ data }: { data: AccountPlanData }) {
  const router = useRouter();
  const [interval, setInterval] = useState<Interval>('year');
  const [buying, setBuying] = useState<Plan | 'PREMIUM' | null>(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  // With several sites, the person says which: never guess what they pay for.
  const [chosenSiteId, setSiteId] = useState('');
  const freeSites = data.premium.sites;
  const siteId =
    (freeSites.length === 1
      ? freeSites[0]
      : freeSites.find((s) => s.id === chosenSiteId)
    )?.id ?? '';
  const searchParams = useSearchParams();
  // Read once: the param is dropped from the URL below, so a reload, Back or a
  // bookmark later never shows a stale activating state.
  const [returnedFromCheckout] = useState(
    () => searchParams?.get('upgrade_success') === 'true',
  );
  const activating = returnedFromCheckout && !data.live;
  const [polls, setPolls] = useState(0);
  const stillActivating = activating && polls < ACTIVATING_MAX_POLLS;

  useEffect(() => {
    if (!returnedFromCheckout) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('upgrade_success');
    window.history.replaceState(window.history.state, '', url);
  }, [returnedFromCheckout]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: polls re-arms the timer after each refresh
  useEffect(() => {
    if (!stillActivating) return;
    const timer = setTimeout(() => {
      setPolls((n) => n + 1);
      router.refresh();
    }, ACTIVATING_POLL_MS);
    return () => clearTimeout(timer);
  }, [stillActivating, polls, router]);

  const reset = () => {
    setBuying(null);
    setOpeningPortal(false);
  };
  useResetOnReturn(reset);
  const onRedirect = ({ url }: { url: string | null }) => {
    if (url) {
      window.location.href = url;
    } else {
      reset();
    }
  };
  const onError = (error: { message: string }) => {
    reset();
    toast.error(error.message);
  };

  const checkout = api.stripe.createAccountCheckoutSession.useMutation({
    onSuccess: onRedirect,
    onError,
  });
  const portal = api.stripe.getAccountBillingPortal.useMutation({
    onSuccess: onRedirect,
    onError,
  });
  const siteCheckout = api.stripe.createCheckoutSession.useMutation({
    onSuccess: onRedirect,
    onError,
  });
  const clicked = (plan: Plan | 'PREMIUM', props = {}) => {
    setBuying(plan);
    markShown();
    posthog.capture('upgrade_cta_clicked', {
      plan,
      interval,
      source: 'account_billing',
      site_count: data.siteCount,
      ...props,
    });
  };
  const choose = (plan: Plan) => {
    clicked(plan);
    checkout.mutate({ plan, interval, source: 'account_billing' });
  };
  const choosePremium = () => {
    clicked('PREMIUM', { siteId });
    siteCheckout.mutate({
      siteId,
      priceId: data.premium.priceIds[interval],
      source: 'account_billing',
    });
  };

  // Nothing to sell it for once every site has Premium.
  const sellPremium = data.siteCount === 0 || data.premium.sites.length > 0;
  const { highlight: better, reason } = comparePlans({
    siteCount: data.payableSiteCount,
    interval,
    premium: data.premium.prices[interval],
    unlimited: data.prices.UNLIMITED[interval],
  });
  // The plan picked on the pricing page comes back as ?plan=.
  const wanted = searchParams?.get('plan')?.toUpperCase();
  const picked = (['PREMIUM', 'UNLIMITED', 'ULTRA'] as const).find(
    (p) => p === wanted && (p !== 'PREMIUM' || sellPremium),
  );
  const highlight = picked ?? (sellPremium ? better : 'UNLIMITED');
  const { ref: shownRef, markShown } = usePromptShown({
    source: 'account_billing',
    plan: highlight,
    siteCount: data.siteCount,
  });

  const plan = data.plan as Plan | null;
  const creditLine = data.creditBalanceCents > 0 && (
    <p className="text-sm text-stone-500 dark:text-zinc-400">
      Credit applied:{' '}
      {formatAmount(
        data.creditBalanceCents / 100,
        (plan &&
          data.interval &&
          data.prices[plan][data.interval as Interval]?.currency) ||
          'USD',
      )}
    </p>
  );

  return (
    <div
      data-testid="account-billing"
      className="rounded-lg border border-stone-200 bg-white dark:border-zinc-700 dark:bg-zinc-950"
    >
      <div className="relative flex flex-col space-y-4 p-5 sm:p-10">
        <h2 id="billing" className="font-dashboard-heading text-xl">
          Billing
        </h2>

        {/* A lapsed plan (canceled, expired) is bought again, with any credit kept. */}
        {!plan || !data.live ? (
          <>
            {creditLine}
            {activating && (
              <p
                role="status"
                className="text-sm font-medium text-stone-700 dark:text-zinc-300"
              >
                {stillActivating
                  ? 'Payment received. Activating your plan…'
                  : 'Payment received. Your plan is taking longer than usual to activate. Refresh this page in a minute, or email support@flowershow.app if it still has not appeared.'}
              </p>
            )}
            <IntervalToggle value={interval} onChange={setInterval} />

            {/* Just paid: the cards are off, so they are no prompt. */}
            <div
              ref={activating ? undefined : shownRef}
              className="grid gap-4 lg:grid-cols-3"
            >
              {sellPremium && (
                <PlanCard
                  name="Premium"
                  scope="One site"
                  price={data.premium.prices[interval]}
                  interval={interval}
                  blurb={PREMIUM_BLURB}
                  highlighted={highlight === 'PREMIUM'}
                >
                  {data.siteCount === 0 ? (
                    <p className="text-sm text-stone-600 dark:text-zinc-300">
                      Premium is for a site.{' '}
                      <Link href="/" className="font-medium underline">
                        Make your first site
                      </Link>
                      , then upgrade it from its settings.
                    </p>
                  ) : (
                    <>
                      {data.premium.sites.length > 1 ? (
                        <label className="text-sm text-stone-600 dark:text-zinc-300">
                          For which site?
                          <select
                            value={siteId}
                            onChange={(e) => setSiteId(e.target.value)}
                            className="mt-1 block w-full rounded-md border border-stone-300 py-2 pl-3 pr-8 text-sm text-stone-900 dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-100"
                          >
                            <option value="">Choose a site</option>
                            {data.premium.sites.map((site) => (
                              <option key={site.id} value={site.id}>
                                {site.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <p className="text-sm text-stone-600 [overflow-wrap:anywhere] dark:text-zinc-300">
                          For {data.premium.sites[0]?.name}
                        </p>
                      )}
                      <LoadingButton
                        onClick={choosePremium}
                        loading={buying === 'PREMIUM'}
                        disabled={
                          activating ||
                          buying !== null ||
                          !siteId ||
                          !data.premium.prices[interval]
                        }
                        variant={
                          highlight === 'PREMIUM' ? 'filled' : 'outlined'
                        }
                      >
                        Choose Premium
                      </LoadingButton>
                    </>
                  )}
                </PlanCard>
              )}
              {(['UNLIMITED', 'ULTRA'] as const).map((p) => (
                <PlanCard
                  key={p}
                  name={PLAN_NAME[p]}
                  scope={unlimitedScope(data.siteCount)}
                  price={data.prices[p][interval]}
                  interval={interval}
                  blurb={PLAN_BLURB[p](formatVisits(data.visitAllowance[p]))}
                  reason={p === 'UNLIMITED' ? reason : null}
                  highlighted={highlight === p}
                >
                  <LoadingButton
                    onClick={() => choose(p)}
                    loading={buying === p}
                    disabled={
                      activating || buying !== null || !data.prices[p][interval]
                    }
                    variant={highlight === p ? 'filled' : 'outlined'}
                  >
                    {`Choose ${PLAN_NAME[p]}`}
                  </LoadingButton>
                </PlanCard>
              ))}
            </div>
            <SupportNote />
          </>
        ) : (
          <>
            <p className="text-lg font-medium">
              {`${PLAN_NAME[plan]}: all ${data.siteCount} ${
                data.siteCount === 1 ? 'site' : 'sites'
              } on Premium`}
            </p>
            {data.granted && (
              <p className="text-sm text-stone-500 dark:text-zinc-400">
                Given to you by Flowershow, free of charge.
              </p>
            )}
            {creditLine}
            {data.cancelAtPeriodEnd && data.currentPeriodEnd && (
              <p className="text-sm font-medium text-amber-600 dark:text-amber-400">
                Ends on {formatDate(data.currentPeriodEnd)}
              </p>
            )}
          </>
        )}
      </div>

      {plan && !data.granted && (
        <div className="flex flex-col items-center justify-center space-y-4 rounded-b-lg border-t border-stone-200 bg-stone-50 px-5 py-3 dark:border-zinc-700 dark:bg-zinc-950 sm:flex-row sm:justify-between sm:space-x-4 sm:space-y-0 sm:px-10">
          <p className="w-full text-sm text-stone-500 dark:text-zinc-400">
            Manage your subscription and payment method.
          </p>
          <LoadingButton
            onClick={() => {
              setOpeningPortal(true);
              portal.mutate();
            }}
            loading={openingPortal}
            variant="outlined"
          >
            Manage billing
          </LoadingButton>
        </div>
      )}
    </div>
  );
}
