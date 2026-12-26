import {
  type CreateCheckoutRequest,
  CreateCheckoutRequestSchema,
  type CreateCheckoutResponse,
  type ManageBillingError,
} from '@flowershow/api-contract';
import type { AccountPlan, SubscriptionStatus } from '@prisma/client';
import { type NextRequest, NextResponse } from 'next/server';
import { env } from '@/env.mjs';
import {
  accountBillingUrl,
  isCoveringAccountStatus,
  premiumPriceId,
} from '@/lib/account-plans';
import {
  type CheckoutResult,
  startAccountCheckout,
  startSiteCheckout,
} from '@/lib/checkout';
import {
  checkCliVersion,
  getClientInfo,
  validateAccessToken,
} from '@/lib/cli-auth';
import PostHogClient from '@/lib/server-posthog';
import { siteAccessDenied } from '@/lib/site-auth';
import { isSiteOwner, siteAuthzSelect, siteRole } from '@/lib/site-authz';
import { getPriceAmount } from '@/lib/stripe-prices';
import prisma from '@/server/db';

const errorJson = (status: number, error: string, message: string) =>
  NextResponse.json({ error, message }, { status });

const manageBilling = (message: string, billingUrl: string) =>
  NextResponse.json(
    {
      error: 'subscription_exists',
      message,
      billingUrl,
    } satisfies ManageBillingError,
    { status: 409 },
  );

/**
 * POST /api/billing/checkout
 * A Stripe payment link for Premium (one site) or an account plan. Charges
 * nothing: a person confirms the payment on Stripe's page.
 */
export async function POST(request: NextRequest) {
  try {
    const versionError = checkCliVersion(request);
    if (versionError) return versionError;

    const auth = await validateAccessToken(request);
    if (!auth?.userId) {
      return errorJson(401, 'unauthorized', 'Not authenticated');
    }

    const parsed = CreateCheckoutRequestSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'invalid_request',
          error_description: parsed.error.message,
          message:
            'Send JSON with plan (premium, unlimited or ultra), interval (month or year) and, for premium only, siteId',
        },
        { status: 400 },
      );
    }

    return parsed.data.plan === 'premium'
      ? await siteCheckout(request, auth.userId, parsed.data)
      : await accountCheckout(request, auth.userId, parsed.data);
  } catch (error) {
    console.error('Error creating a checkout link:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'POST /api/billing/checkout',
      ...getClientInfo(request),
    });
    await posthog.shutdown();
    const fromStripe = String(
      (error as { type?: unknown } | null)?.type ?? '',
    ).startsWith('Stripe');
    return fromStripe
      ? errorJson(
          502,
          'payment_unavailable',
          "Couldn't get a payment link just now. Try again in a minute.",
        )
      : errorJson(500, 'internal_error', 'Failed to create a payment link');
  }
}

async function siteCheckout(
  request: NextRequest,
  userId: string,
  wanted: CreateCheckoutRequest,
): Promise<NextResponse> {
  const site = await prisma.site.findUnique({
    where: { id: wanted.siteId },
    select: {
      id: true,
      ...siteAuthzSelect(userId),
      planSource: true,
      projectName: true,
      previewPrNumber: true,
      user: { select: { email: true } },
      subscription: { select: subscriptionSelect },
    },
  });
  // A pull request preview goes away by itself: never sell a plan for it.
  if (!site || site.previewPrNumber != null) {
    return errorJson(404, 'not_found', 'Site not found');
  }
  const denied = siteAccessDenied(siteRole(userId, site));
  // A lapsed member may not publish, but is not told to pay for it either.
  if (denied || !isSiteOwner(userId, site)) {
    return errorJson(
      403,
      'forbidden',
      'Only the site owner can upgrade this site',
    );
  }
  // Premium from the account, or granted by us, doesn't depend on the site's
  // own subscription.
  const own =
    site.plan === 'PREMIUM' && site.planSource !== 'SITE'
      ? null
      : site.subscription;
  if (own && hasPaymentProblem(own)) {
    return manageBilling(
      'This site has a subscription with a payment problem. Fix it in the billing settings.',
      `https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/site/${site.id}/settings#billing`,
    );
  }
  if (site.plan === 'PREMIUM') return covered(wanted, own);

  const result = await startSiteCheckout(
    prisma,
    site,
    premiumPriceId(wanted.interval),
  );
  if (!result.ok && result.code === 'subscription_exists') {
    return manageBilling(
      'This site already has a subscription. Manage it in the billing settings.',
      `https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/site/${site.id}/settings#billing`,
    );
  }
  return respond(request, userId, wanted, result);
}

async function accountCheckout(
  request: NextRequest,
  userId: string,
  wanted: CreateCheckoutRequest,
): Promise<NextResponse> {
  const plan = wanted.plan.toUpperCase() as AccountPlan;
  const [account, user] = await Promise.all([
    prisma.accountSubscription.findUnique({
      where: { userId },
      select: { plan: true, ...subscriptionSelect },
    }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { accountPlanGrant: true },
    }),
  ]);
  if (account && hasPaymentProblem(account)) {
    return manageBilling(
      'Your account plan has a payment problem. Fix it in the billing settings.',
      accountBillingUrl(),
    );
  }
  const paid = account && isCoveringAccountStatus(account.status);
  const has = paid ? account.plan : user?.accountPlanGrant;
  // Ultra includes everything in Unlimited.
  if (has === plan || has === 'ULTRA') {
    return covered(wanted, paid ? account : null);
  }

  const result = await startAccountCheckout(
    prisma,
    userId,
    plan,
    wanted.interval,
  );
  if (
    !result.ok &&
    (result.code === 'subscription_exists' || result.code === 'already_premium')
  ) {
    return manageBilling(
      'This account already has a plan. Change it in the billing settings.',
      accountBillingUrl(),
    );
  }
  return respond(request, userId, wanted, result);
}

const subscriptionSelect = {
  status: true,
  cancelAtPeriodEnd: true,
  currentPeriodEnd: true,
} as const;

type OwnSubscription = {
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date;
};

const hasPaymentProblem = ({ status }: OwnSubscription) =>
  status === 'past_due' || status === 'unpaid' || status === 'incomplete';

const covered = (
  wanted: CreateCheckoutRequest,
  subscription: OwnSubscription | null,
) =>
  NextResponse.json({
    plan: wanted.plan,
    interval: wanted.interval,
    siteId: wanted.siteId ?? null,
    alreadyPremium: true,
    checkoutUrl: null,
    amount: null,
    currency: null,
    expiresAt: null,
    endsAt: subscription?.cancelAtPeriodEnd
      ? subscription.currentPeriodEnd.toISOString()
      : null,
  } satisfies CreateCheckoutResponse);

async function respond(
  request: NextRequest,
  userId: string,
  wanted: CreateCheckoutRequest,
  result: CheckoutResult,
): Promise<NextResponse> {
  if (
    !result.ok &&
    (result.code === 'payment_received' || result.code === 'checkout_busy')
  ) {
    return errorJson(409, result.code, result.message);
  }
  if (!result.ok || !result.url) {
    return errorJson(
      502,
      'payment_unavailable',
      result.ok ? "Couldn't get a payment link just now." : result.message,
    );
  }
  // A coupon makes the list price wrong. Stripe's page always has the real one.
  const price = result.couponId ? null : await getPriceAmount(result.priceId);

  const posthog = PostHogClient();
  posthog.capture({
    distinctId: userId,
    event: 'checkout_link_created',
    properties: {
      plan: wanted.plan,
      interval: wanted.interval,
      siteId: wanted.siteId,
      ...getClientInfo(request),
    },
  });
  await posthog.shutdown();

  return NextResponse.json(
    {
      plan: wanted.plan,
      interval: wanted.interval,
      siteId: wanted.siteId ?? null,
      alreadyPremium: false,
      checkoutUrl: result.url,
      amount: price?.amount ?? null,
      currency: price?.currency ?? null,
      expiresAt: result.expiresAt.toISOString(),
      endsAt: null,
    } satisfies CreateCheckoutResponse,
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
