/**
 * Where someone met an upgrade. The same `source` goes on every upgrade event,
 * from the prompt to the purchase: see docs/aarrr-metrics.md.
 */
export const UPGRADE_SOURCES = [
  'dashboard_plan_line',
  'locked_setting',
  'site_access',
  'site_premium',
  'billing_settings',
  'account_billing',
  'api',
  'unknown',
] as const;

export type UpgradeSource = (typeof UPGRADE_SOURCES)[number];
export type PaidPlan = 'PREMIUM' | 'UNLIMITED' | 'ULTRA';

/** Where a locked feature sends the site's owner, and how many sites they have. */
export type UpgradeTarget = { href: string; siteCount?: number };
