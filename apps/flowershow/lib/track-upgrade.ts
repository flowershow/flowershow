import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { BillingInterval } from '@/lib/account-plans';
import { log, SeverityNumber } from '@/lib/otel-logger';
import PostHogClient from '@/lib/server-posthog';
import type { PaidPlan, UpgradeSource } from '@/lib/upgrade-events';

// Someone is waiting to pay: don't hold them up when PostHog is slow.
const FLUSH_TIMEOUT_MS = 1500;

/** A stable UUID (version 8: made from a hash). */
function uuidFrom(text: string): string {
  const hex = createHash('sha256').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Records a step of an upgrade. Never throws: paying matters more. */
export async function trackUpgrade(
  db: Pick<PrismaClient, 'site'>,
  event: 'checkout_started' | 'plan_bought',
  userId: string,
  properties: {
    source: UpgradeSource;
    plan: PaidPlan;
    interval: BillingInterval;
  },
  /** Same id and time, same event: PostHog keeps one if Stripe sends it twice. */
  once?: { id: string; at: Date },
): Promise<void> {
  try {
    const siteCount = await db.site.count({
      where: { userId, isTemporary: false },
    });
    const posthog = PostHogClient();
    posthog.capture({
      distinctId: userId,
      event,
      properties: { ...properties, site_count: siteCount },
      ...(once && {
        uuid: uuidFrom(`${event}:${once.id}`),
        timestamp: once.at,
      }),
    });
    await posthog.shutdown(FLUSH_TIMEOUT_MS);
  } catch (error) {
    log('Upgrade event not recorded', SeverityNumber.WARN, {
      event,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
