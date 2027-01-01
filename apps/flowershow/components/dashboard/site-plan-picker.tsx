'use client';

import posthog from 'posthog-js';
import { useState } from 'react';
import { toast } from 'sonner';

import type { BillingInterval } from '@/lib/account-plans';
import { comparePlans } from '@/lib/plan-choice';
import { api } from '@/trpc/react';
import { LoadingButton } from './loading-button';
import {
  IntervalToggle,
  PlanCard,
  PREMIUM_BLURB,
  SupportNote,
  UNLIMITED_BLURB,
  unlimitedScope,
  useResetOnReturn,
} from './plan-card';
import { usePromptShown } from './upgrade-prompt';

type Price = { amount: number; currency: string };
type Prices = Record<BillingInterval, Price | null>;

/**
 * What a site without Premium can buy: Premium for it, or Unlimited for all
 * of the owner's sites. `unlimited` is left out for someone whose account
 * already has a plan.
 */
export default function SitePlanPicker({
  siteId,
  siteName,
  siteCount,
  payableSiteCount,
  activeSiteCount,
  premium,
  premiumPriceIds,
  unlimited,
}: {
  siteId: string;
  siteName: string;
  siteCount: number;
  /** `siteCount` without the sites we gave Premium to. */
  payableSiteCount: number;
  activeSiteCount: number;
  premium: Prices;
  premiumPriceIds: Partial<Record<BillingInterval, string>>;
  unlimited?: Prices;
}) {
  const [interval, setInterval] = useState<BillingInterval>('year');
  const [buying, setBuying] = useState<'PREMIUM' | 'UNLIMITED' | null>(null);
  useResetOnReturn(() => setBuying(null));

  const handlers = {
    onSuccess: ({ url }: { url: string | null }) => {
      if (url) window.location.href = url;
      else setBuying(null);
    },
    onError: (error: { message: string }) => {
      setBuying(null);
      toast.error(error.message);
    },
  };
  const siteCheckout = api.stripe.createCheckoutSession.useMutation(handlers);
  const accountCheckout =
    api.stripe.createAccountCheckoutSession.useMutation(handlers);

  const buy = (plan: 'PREMIUM' | 'UNLIMITED') => {
    const priceId = premiumPriceIds[interval];
    if (plan === 'PREMIUM' && !priceId) {
      toast.error('Premium is not available right now. Please try again.');
      return;
    }
    setBuying(plan);
    markShown();
    posthog.capture('upgrade_cta_clicked', {
      siteId,
      plan,
      interval,
      source: 'billing_settings',
      site_count: siteCount,
      current_site_count: activeSiteCount,
    });
    if (plan === 'PREMIUM' && priceId)
      siteCheckout.mutate({ siteId, priceId, source: 'billing_settings' });
    else
      accountCheckout.mutate({
        plan: 'UNLIMITED',
        interval,
        source: 'billing_settings',
      });
  };

  const { highlight, reason } = comparePlans({
    siteCount: payableSiteCount,
    interval,
    premium: premium[interval],
    unlimited: unlimited?.[interval] ?? null,
  });
  const { ref: shownRef, markShown } = usePromptShown({
    source: 'billing_settings',
    plan: highlight,
    siteCount,
  });

  return (
    <div className="space-y-4">
      <IntervalToggle value={interval} onChange={setInterval} />
      <div ref={shownRef} className="grid gap-4 md:grid-cols-2">
        <PlanCard
          name="Premium"
          scope={`This site, ${siteName}`}
          price={premium[interval]}
          interval={interval}
          blurb={PREMIUM_BLURB}
          highlighted={highlight === 'PREMIUM'}
        >
          <LoadingButton
            onClick={() => buy('PREMIUM')}
            loading={buying === 'PREMIUM'}
            disabled={buying !== null || !premium[interval]}
            variant={highlight === 'PREMIUM' ? 'filled' : 'outlined'}
          >
            Get Premium for this site
          </LoadingButton>
        </PlanCard>
        {unlimited && (
          <PlanCard
            name="Unlimited"
            scope={unlimitedScope(siteCount)}
            price={unlimited[interval]}
            interval={interval}
            blurb={UNLIMITED_BLURB}
            reason={reason}
            highlighted={highlight === 'UNLIMITED'}
          >
            <LoadingButton
              onClick={() => buy('UNLIMITED')}
              loading={buying === 'UNLIMITED'}
              disabled={buying !== null || !unlimited[interval]}
              variant={highlight === 'UNLIMITED' ? 'filled' : 'outlined'}
            >
              {siteCount > 1
                ? `Get Unlimited for all ${siteCount} sites`
                : 'Get Unlimited'}
            </LoadingButton>
          </PlanCard>
        )}
      </div>
      <SupportNote />
    </div>
  );
}
