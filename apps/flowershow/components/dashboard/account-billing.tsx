'use client';

import { Radio, RadioGroup } from '@headlessui/react';
import type { inferRouterOutputs } from '@trpc/server';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import {
  formatAmount,
  formatVisits,
  perMonthDisplay,
} from '@/lib/price-display';
import type { AppRouter } from '@/server/api/root';
import { api } from '@/trpc/react';
import { LoadingButton } from './loading-button';

export type AccountPlanData =
  inferRouterOutputs<AppRouter>['stripe']['getAccountPlan'];

type Plan = 'UNLIMITED' | 'ULTRA';
type Interval = 'month' | 'year';

// Yearly first and the default.
const frequencies = [
  { value: 'year', label: 'Yearly' },
  { value: 'month', label: 'Monthly' },
] as const;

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
  const [frequency, setFrequency] = useState<(typeof frequencies)[number]>(
    frequencies[0],
  );
  const [loading, setLoading] = useState(false);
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

  const onRedirect = ({ url }: { url: string | null }) => {
    if (url) {
      window.location.href = url;
    } else {
      setLoading(false);
    }
  };
  const onError = (error: { message: string }) => {
    setLoading(false);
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
  const choose = (plan: Plan) => {
    setLoading(true);
    checkout.mutate({ plan, interval: frequency.value as Interval });
  };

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
            <fieldset aria-label="Payment frequency" className="inline-block">
              <RadioGroup
                value={frequency}
                onChange={setFrequency}
                className="grid grid-cols-2 gap-x-1 rounded-md p-1 text-center text-xs/5 font-semibold ring-1 ring-inset ring-stone-200 dark:ring-zinc-700"
              >
                {frequencies.map((option) => (
                  <Radio
                    key={option.value}
                    value={option}
                    className="cursor-pointer rounded-md px-2.5 py-1 text-stone-500 data-[checked]:bg-black data-[checked]:text-white dark:text-zinc-400"
                  >
                    {option.label}
                  </Radio>
                ))}
              </RadioGroup>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              {(['UNLIMITED', 'ULTRA'] as const).map((p) => {
                const price = data.prices[p][frequency.value];
                const display =
                  price && perMonthDisplay(price, frequency.value);
                return (
                  <div
                    key={p}
                    className="flex flex-col space-y-3 rounded-md p-4 ring-1 ring-inset ring-stone-200 dark:ring-zinc-700"
                  >
                    <p className="font-medium">{PLAN_NAME[p]}</p>
                    <p className="text-sm text-stone-600 dark:text-zinc-300">
                      {PLAN_BLURB[p](formatVisits(data.visitAllowance[p]))}
                    </p>
                    {display && (
                      <div>
                        <p className="text-xl font-semibold tracking-tight text-stone-900 dark:text-zinc-100">
                          {display.perMonth}
                        </p>
                        {display.billed && (
                          <p className="text-sm text-stone-500 dark:text-zinc-400">
                            {display.billed}
                          </p>
                        )}
                      </div>
                    )}
                    <LoadingButton
                      onClick={() => choose(p)}
                      loading={loading}
                      disabled={activating}
                      variant="filled"
                    >
                      {`Choose ${PLAN_NAME[p]}`}
                    </LoadingButton>
                  </div>
                );
              })}
            </div>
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
              setLoading(true);
              portal.mutate();
            }}
            loading={loading}
            variant="outlined"
          >
            Manage billing
          </LoadingButton>
        </div>
      )}
    </div>
  );
}
