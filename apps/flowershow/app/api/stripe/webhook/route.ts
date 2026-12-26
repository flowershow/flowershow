import type { StripeWebhookReceivedResponse } from '@flowershow/api-contract';
import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import { env } from '@/env.mjs';
import { PremiumDowngradeEmail } from '@/emails/premium-downgrade';
import { PremiumExpiredEmail } from '@/emails/premium-expired';
import { PremiumUpgradeEmail } from '@/emails/premium-upgrade';
import { RenewalReminderEmail } from '@/emails/renewal-reminder';
import { isLiveSiteStatus } from '@/lib/account-plans';
import { sendEmail } from '@/lib/email';
import { flushLogs, log, SeverityNumber } from '@/lib/otel-logger';
import PostHogClient from '@/lib/server-posthog';
import { reconcileUserSitePlans } from '@/lib/site-plans';
import {
  FLOWERSHOW_PLATFORM,
  getSubscriptionKind,
  isFlowershowSubscription,
  stripe,
} from '@/lib/stripe';
import { sendTransactionalEmail } from '@/lib/transactional-email';
import prisma from '@/server/db';
import { handleAccountEvent } from './account';

// Releasing a custom domain can wait for a change in progress (lib/custom-domain.ts).
export const maxDuration = 60;

// Email ownership: payment-failure emails are sent by Stripe itself.
// We therefore do NOT handle `invoice.payment_failed` here.
// Flowershow only sends emails Stripe does not: annual renewal reminders
// (invoice.upcoming) and involuntary-expiry notices (subscription cancelled on
// payment_failure, handled in the subscription case below).
const relevantEvents = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.upcoming',
]);

const ROUTE = 'POST /api/stripe/webhook';

const billingSettingsUrl = (siteId: string) =>
  `https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/site/${siteId}/settings`;

function formatAmount(
  amountInCents: number | null | undefined,
  currency = 'usd',
) {
  const value = (amountInCents ?? 0) / 100;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: (currency || 'usd').toUpperCase(),
    }).format(value);
  } catch {
    return `$${value.toFixed(2)}`;
  }
}

export async function POST(req: Request) {
  const body = await req.text();
  const sig = (await headers()).get('Stripe-Signature');

  let event;

  try {
    event = stripe.webhooks.constructEvent(
      body,
      sig!,
      env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (err: any) {
    const posthog = PostHogClient();
    posthog.captureException(err, 'system', {
      route: 'POST /api/stripe/webhook',
      step: 'webhook_verification',
    });
    await posthog.shutdown();
    return NextResponse.json(
      { message: `Webhook Error: ${err.message}` },
      { status: 400 },
    );
  }

  if (relevantEvents.has(event.type)) {
    try {
      switch (event.type) {
        case 'checkout.session.completed': {
          const checkoutSession = event.data.object as any;
          const siteId = checkoutSession.metadata?.siteId;

          // Shared Stripe account: ignore checkout sessions that aren't ours.
          // Our sessions always carry metadata.platform (and metadata.siteId);
          // foreign products' sessions carry neither.
          if (
            checkoutSession.metadata?.platform !== FLOWERSHOW_PLATFORM &&
            !siteId
          ) {
            log(
              'Ignoring non-Flowershow checkout.session.completed',
              SeverityNumber.INFO,
              {
                route: ROUTE,
                eventId: event.id,
                eventType: event.type,
                stripeCustomerId: checkoutSession.customer,
                reason: 'not_flowershow',
              },
            );
            break;
          }

          // Provisioning premium requires a subscription id. Non-subscription
          // checkouts (e.g. one-time payments from other products) carry a null
          // subscription — bail out rather than calling retrieve(null), which
          // throws "subscription_exposed_id must be a string, but got: null".
          if (typeof checkoutSession.subscription !== 'string') {
            log(
              'Ignoring checkout.session.completed without a subscription id',
              SeverityNumber.WARN,
              {
                route: ROUTE,
                eventId: event.id,
                eventType: event.type,
                siteId,
                stripeCustomerId: checkoutSession.customer,
                reason: 'missing_subscription_id',
              },
            );
            break;
          }

          // Deliberately not behind accountPlansEnabled(): inert while the
          // price ids are null, and phase 3 grandfathering relies on it.
          if (checkoutSession.metadata?.kind === 'account') {
            await handleAccountEvent(event);
            break;
          }

          const subscription = await stripe.subscriptions.retrieve(
            checkoutSession.subscription,
          );

          const priceId = subscription.items.data[0]?.price?.id;
          const interval =
            subscription.items.data[0]?.price?.recurring?.interval;

          if (!priceId || !interval) {
            throw new Error('Missing required subscription data');
          }

          // Check for existing subscription
          const existingSubscription = await prisma.subscription.findUnique({
            where: { siteId: checkoutSession.metadata.siteId },
          });

          // If there's an existing subscription that is over, delete it
          if (
            existingSubscription &&
            !isLiveSiteStatus(existingSubscription.status)
          ) {
            await prisma.subscription.delete({
              where: { id: existingSubscription.id },
            });
          }

          // Create new subscription
          await prisma.subscription.create({
            data: {
              siteId: checkoutSession.metadata.siteId,
              stripeCustomerId: checkoutSession.customer,
              stripeSubscriptionId: subscription.id,
              stripePriceId: priceId,
              status: subscription.status,
              interval: interval,
              currentPeriodStart: new Date(
                subscription.current_period_start * 1000,
              ),
              currentPeriodEnd: new Date(
                subscription.current_period_end * 1000,
              ),
              cancelAtPeriodEnd: subscription.cancel_at_period_end,
            },
          });

          const site = await prisma.site.findUnique({
            where: { id: checkoutSession.metadata.siteId },
            include: { user: true },
          });
          if (!site) {
            throw new Error('Site not found for checkout session');
          }

          // The live Subscription row written above makes the site PREMIUM
          // (source SITE) through the reconciler.
          await reconcileUserSitePlans(site.userId);

          const posthog = PostHogClient();
          posthog.capture({
            distinctId: site.userId,
            event: 'site_upgraded',
            properties: {
              siteId: checkoutSession.metadata.siteId,
              interval: interval,
              priceId: priceId,
            },
          });
          await posthog.shutdown();

          // Send premium upgrade email
          const upgradeUserName = site.user.name?.split(' ')[0] || 'there';
          await sendEmail({
            to: site.user.email!,
            subject: "You're now on Flowershow Premium",
            react: PremiumUpgradeEmail({
              userName: upgradeUserName,
              dashboardUrl: `https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`,
              discordInviteUrl: env.DISCORD_PREMIUM_INVITE_URL,
            }),
          });

          break;
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted': {
          const subscription = event.data.object as any;

          // Shared Stripe account: ignore subscriptions that aren't ours before
          // touching the DB. Foreign products' subscriptions are the common
          // case here and must not error.
          if (!isFlowershowSubscription(subscription)) {
            log(
              'Ignoring non-Flowershow subscription event',
              SeverityNumber.INFO,
              {
                route: ROUTE,
                eventId: event.id,
                eventType: event.type,
                stripeSubscriptionId: subscription.id,
                stripeCustomerId: subscription.customer,
                reason: 'not_flowershow',
              },
            );
            break;
          }

          if (getSubscriptionKind(subscription) === 'account') {
            await handleAccountEvent(event);
            break;
          }

          // Per-site subscriptions are provisioned by checkout.session.completed.
          if (event.type === 'customer.subscription.created') {
            break;
          }

          const dbSubscription = await prisma.subscription.findUnique({
            where: {
              stripeSubscriptionId: subscription.id,
            },
            include: {
              site: true,
            },
          });

          if (!dbSubscription) {
            // Looks like ours (metadata/price match) but we have no local
            // record — nothing to update. Log and no-op rather than throwing,
            // which would make Stripe retry the event for ~3 days.
            log(
              'Flowershow subscription not found in DB; ignoring',
              SeverityNumber.WARN,
              {
                route: ROUTE,
                eventId: event.id,
                eventType: event.type,
                stripeSubscriptionId: subscription.id,
                stripeCustomerId: subscription.customer,
                reason: 'subscription_not_in_db',
              },
            );
            break;
          }

          const priceId = subscription.items.data[0]?.price?.id;
          const interval =
            subscription.items.data[0]?.price?.recurring?.interval;

          if (!priceId || !interval) {
            throw new Error('Missing required subscription data');
          }

          // Stripe does not order events and canceled is final: a late update
          // (consolidation sends two just before cancelling) must not turn a
          // canceled row live again.
          if (
            dbSubscription.status === 'canceled' &&
            subscription.status !== 'canceled'
          ) {
            break;
          }

          // Folded into an account plan: the site stays Premium, so this is
          // not a cancellation (no email, no cancel bonus, no domain removal).
          if (subscription.metadata?.reason === 'consolidated') {
            await prisma.subscription.update({
              where: { stripeSubscriptionId: subscription.id },
              data: {
                status: subscription.status,
                currentPeriodStart: new Date(
                  subscription.current_period_start * 1000,
                ),
                currentPeriodEnd: new Date(
                  subscription.current_period_end * 1000,
                ),
                cancelAtPeriodEnd: subscription.cancel_at_period_end,
                stripePriceId: priceId,
                interval: interval,
              },
            });
            await reconcileUserSitePlans(dbSubscription.site.userId);
            break;
          }

          // Detect new cancellation: cancel_at_period_end just flipped to true
          const justCancelled =
            subscription.cancel_at_period_end === true &&
            dbSubscription.cancelAtPeriodEnd === false;

          // Look up the user to check if they've already received the cancel bonus
          const user = await prisma.user.findUnique({
            where: { id: dbSubscription.site.userId },
          });

          const bonusAlreadyGranted = user?.cancelBonusGrantedAt != null;
          const grantBonus = justCancelled && !bonusAlreadyGranted;

          // Compute period end to store:
          // - Grant bonus (first cancellation ever for this user): extend by 3 months
          // - Already cancelled on this sub: preserve our extended date
          // - Otherwise: use Stripe's value
          let periodEnd: Date;
          if (grantBonus) {
            periodEnd = new Date(subscription.current_period_end * 1000);
            periodEnd.setMonth(periodEnd.getMonth() + 3);
          } else if (
            subscription.cancel_at_period_end === true &&
            dbSubscription.cancelAtPeriodEnd === true
          ) {
            // Subsequent update events (e.g. cancellation reason submission) —
            // keep the extended date we already stored
            periodEnd = dbSubscription.currentPeriodEnd;
          } else {
            periodEnd = new Date(subscription.current_period_end * 1000);
          }

          await prisma.subscription.update({
            where: {
              stripeSubscriptionId: subscription.id,
            },
            data: {
              status: subscription.status,
              currentPeriodStart: new Date(
                subscription.current_period_start * 1000,
              ),
              currentPeriodEnd: periodEnd,
              cancelAtPeriodEnd: subscription.cancel_at_period_end,
              stripePriceId: priceId,
              interval: interval,
            },
          });

          if (justCancelled) {
            if (grantBonus) {
              await prisma.user.update({
                where: { id: dbSubscription.site.userId },
                data: { cancelBonusGrantedAt: new Date() },
              });
            }

            const posthog = PostHogClient();
            posthog.capture({
              distinctId: dbSubscription.site.userId,
              event: 'subscription_canceled',
              properties: {
                siteId: dbSubscription.siteId,
                interval: interval,
                priceId: priceId,
                bonusGranted: grantBonus,
              },
            });
            await posthog.shutdown();

            if (user?.email) {
              const extendedEndDate = grantBonus
                ? periodEnd.toLocaleDateString('en-US', {
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                  })
                : null;

              const downgradeUserName = user.name?.split(' ')[0] || 'there';
              await sendEmail({
                to: user.email,
                subject: 'Your Flowershow subscription has been cancelled',
                react: PremiumDowngradeEmail({
                  userName: downgradeUserName,
                  extendedEndDate,
                }),
              });
            }
          }

          // When Stripe confirms the subscription is fully cancelled, the
          // reconciler downgrades the site to FREE unless something else
          // (a manual grant, the account plan) keeps it Premium.
          if (subscription.status === 'canceled') {
            await reconcileUserSitePlans(dbSubscription.site.userId);

            // Involuntary expiry: the subscription was cancelled because payment
            // failed (not a voluntary cancellation). Send a distinct "expired,
            // reactivate anytime" email.
            const cancellationReason =
              subscription.cancellation_details?.reason;
            if (cancellationReason === 'payment_failure' && user?.email) {
              const expiredUserName = user.name?.split(' ')[0] || 'there';
              await sendTransactionalEmail({
                to: user.email,
                subject: 'Your Flowershow Premium has expired',
                react: PremiumExpiredEmail({
                  userName: expiredUserName,
                  siteName: dbSubscription.site.projectName,
                  reactivateUrl: billingSettingsUrl(dbSubscription.siteId),
                }),
                type: 'premium_expired',
                userId: user.id,
                idempotencyKey: `expiry:${subscription.id}`,
                distinctId: user.id,
                properties: { siteId: dbSubscription.siteId },
              });
            }
          }

          break;
        }
        case 'invoice.upcoming': {
          const invoice = event.data.object as any;
          const stripeSubscriptionId = invoice.subscription;

          if (!stripeSubscriptionId) {
            break;
          }

          const dbSubscription = await prisma.subscription.findUnique({
            where: { stripeSubscriptionId },
            include: { site: { include: { user: true } } },
          });

          const user = dbSubscription?.site.user;
          if (!dbSubscription || !user?.email) {
            break;
          }

          // Annual plans only — monthly renewals send nothing.
          const lineInterval =
            invoice.lines?.data?.[0]?.price?.recurring?.interval;
          const interval = lineInterval ?? dbSubscription.interval;
          if (interval !== 'year') {
            break;
          }

          const periodEnd: number | null =
            invoice.period_end ?? invoice.next_payment_attempt ?? null;
          const renewalDate = periodEnd
            ? new Date(periodEnd * 1000).toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              })
            : 'soon';
          const amount = formatAmount(invoice.amount_due, invoice.currency);

          const renewalUserName = user.name?.split(' ')[0] || 'there';
          await sendTransactionalEmail({
            to: user.email,
            subject: 'Your Flowershow Premium renews soon',
            react: RenewalReminderEmail({
              userName: renewalUserName,
              siteName: dbSubscription.site.projectName,
              renewalDate,
              amount,
              manageBillingUrl: billingSettingsUrl(dbSubscription.siteId),
            }),
            type: 'renewal_reminder',
            userId: user.id,
            idempotencyKey: `renewal:${stripeSubscriptionId}:${periodEnd}`,
            distinctId: user.id,
            properties: { siteId: dbSubscription.siteId, interval: 'year' },
          });

          break;
        }
        default:
          throw new Error('Unhandled relevant event!');
      }
    } catch (error) {
      console.error(`❌ Webhook handler failed:`, error);
      const posthog = PostHogClient();
      // Attach event id + type so a captured exception carries the payload
      // needed to look the event up in Stripe and replay it.
      posthog.captureException(error, 'system', {
        route: ROUTE,
        eventId: event.id,
        eventType: event.type,
      });
      await posthog.shutdown();
      await flushLogs();
      return NextResponse.json(
        { message: 'Webhook handler failed' },
        { status: 500 },
      );
    }
  }

  await flushLogs();
  return NextResponse.json({
    received: true,
  } satisfies StripeWebhookReceivedResponse);
}
