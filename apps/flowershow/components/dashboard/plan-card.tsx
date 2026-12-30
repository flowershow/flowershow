'use client';

import { Radio, RadioGroup } from '@headlessui/react';
import clsx from 'clsx';
import { type ReactNode, useEffect } from 'react';

import {
  ACCOUNT_PLAN_VISIT_ALLOWANCE,
  type BillingInterval,
} from '@/lib/account-plans';
import { formatVisits, perMonthDisplay } from '@/lib/price-display';

// UTC: the calendar day stored, whatever the viewer's timezone.
export const formatBillingDate = (date: Date | string) =>
  new Date(date).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });

export const PREMIUM_BLURB =
  'Your own domain, full-text search, password protection and no Flowershow badge.';

export const UNLIMITED_BLURB = `Every site on Premium, with ${formatVisits(ACCOUNT_PLAN_VISIT_ALLOWANCE.UNLIMITED)} visits a month shared between them.`;

/** What Unlimited covers, in terms of the sites this account has. */
export const unlimitedScope = (siteCount: number) =>
  siteCount > 1
    ? `All ${siteCount} of your sites, and new ones`
    : 'Every site you make';

export function SupportNote() {
  return (
    <p className="text-sm text-stone-700 dark:text-zinc-300">
      Flowershow is two people and no investors. Your subscription keeps it
      going.
    </p>
  );
}

/** Browser Back from Stripe can restore the page as it was left, mid-click. */
export function useResetOnReturn(reset: () => void) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only calls state setters
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) reset();
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);
}

/** Yearly first, as on the pricing page. */
export function IntervalToggle({
  value,
  onChange,
}: {
  value: BillingInterval;
  onChange: (interval: BillingInterval) => void;
}) {
  return (
    <fieldset aria-label="Payment frequency" className="w-fit">
      <RadioGroup
        value={value}
        onChange={onChange}
        className="grid grid-cols-2 gap-x-1 rounded-md p-1 text-center text-xs/5 font-semibold ring-1 ring-inset ring-stone-200 dark:ring-zinc-700"
      >
        {(['year', 'month'] as const).map((interval) => (
          <Radio
            key={interval}
            value={interval}
            className="cursor-pointer rounded-md px-2.5 py-1 text-stone-500 data-[checked]:bg-black data-[checked]:text-white dark:text-zinc-400"
          >
            {interval === 'year' ? 'Yearly' : 'Monthly'}
          </Radio>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

/** One plan to buy. `children` is the way to buy it, kept at the bottom. */
export function PlanCard({
  name,
  scope,
  price,
  interval,
  blurb,
  reason,
  highlighted,
  children,
}: {
  name: string;
  scope: string;
  price: { amount: number; currency: string } | null;
  interval: BillingInterval;
  blurb: string;
  reason?: string | null;
  highlighted: boolean;
  children: ReactNode;
}) {
  const display = price && perMonthDisplay(price, interval);
  return (
    <section
      aria-label={name}
      data-highlighted={highlighted}
      className={clsx(
        'flex min-w-0 flex-col space-y-3 rounded-md p-4 ring-inset',
        highlighted
          ? 'ring-2 ring-pink-700 dark:ring-pink-400'
          : 'ring-1 ring-stone-200 dark:ring-zinc-700',
      )}
    >
      <div>
        <h3 className="font-medium">{name}</h3>
        <p className="text-sm text-stone-600 [overflow-wrap:anywhere] dark:text-zinc-300">
          {scope}
        </p>
      </div>
      {display ? (
        <p className="text-xl font-semibold tracking-tight text-stone-900 dark:text-zinc-100">
          {display}
        </p>
      ) : (
        <p className="text-sm text-stone-600 dark:text-zinc-300">
          We can&apos;t load the price right now. Please refresh the page.
        </p>
      )}
      <p className="text-sm text-stone-600 dark:text-zinc-300">{blurb}</p>
      {reason && (
        <p className="text-sm font-medium text-pink-700 dark:text-pink-400">
          {reason}
        </p>
      )}
      <div className="!mt-auto flex flex-col space-y-3 pt-3">{children}</div>
    </section>
  );
}
