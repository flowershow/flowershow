import type { PrismaClient } from '@prisma/client';
import type { BillingInterval } from '@/lib/account-plans';
import { log, SeverityNumber } from '@/lib/otel-logger';
import PostHogClient from '@/lib/server-posthog';
import type { PaidPlan, UpgradeSource } from '@/lib/upgrade-events';

// Someone is waiting to pay: don't hold them up when PostHog is slow.
const FLUSH_TIMEOUT_MS = 1500;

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
    });
    await posthog.shutdown(FLUSH_TIMEOUT_MS);
  } catch (error) {
    log('Upgrade event not recorded', SeverityNumber.WARN, {
      event,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
