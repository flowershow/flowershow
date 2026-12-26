import type { Plan, PlanSource } from '@prisma/client';

export const MB = 1_048_576;
export const GB = 1_073_741_824;

export type PlanLimits = {
  siteSoftBytes: number;
  siteHardBytes: number;
  freePoolHardBytes: number | null;
};

export const PLAN_LIMITS: Readonly<Record<Plan, Readonly<PlanLimits>>> =
  Object.freeze({
    FREE: {
      siteSoftBytes: 100 * MB,
      siteHardBytes: 200 * MB,
      freePoolHardBytes: 1 * GB,
    },
    PREMIUM: {
      siteSoftBytes: 5 * GB,
      siteHardBytes: 10 * GB,
      freePoolHardBytes: null,
    },
  });

export enum Feature {
  CustomDomain = 'CustomDomain',
  NoBranding = 'NoBranding',
  Search = 'Search',
  PasswordProtection = 'PasswordProtection',
  InvitedReaders = 'InvitedReaders',
  CustomHead = 'CustomHead',
  PageScripts = 'PageScripts',
  CustomFooter = 'CustomFooter',
  CustomNavbar = 'CustomNavbar',
  PrPreviews = 'PrPreviews',
  // AutoSync = "AutoSync",
  // Comments = "Comments",
  // Analytics = "Analytics",
}

// Define which features are available for each plan
const PREMIUM_FEATURES: Feature[] = [
  Feature.CustomDomain,
  Feature.NoBranding,
  Feature.Search,
  Feature.PasswordProtection,
  Feature.InvitedReaders,
  Feature.CustomHead,
  Feature.PageScripts,
  Feature.CustomFooter,
  Feature.CustomNavbar,
  Feature.PrPreviews,
  // Feature.AutoSync,
  // Feature.Comments,
  // Feature.Analytics,
];

export type Entitlements = {
  plan: Plan;
  isPaid: boolean;
  features: ReadonlySet<Feature>;
  limits: PlanLimits;
  planSource: PlanSource | null;
};

/**
 * Resolve what a site is entitled to. Pure, no DB access.
 */
export function getEntitlements(site: {
  plan?: Plan | null;
  planSource?: PlanSource | null;
}): Entitlements {
  const plan: Plan = site.plan === 'PREMIUM' ? 'PREMIUM' : 'FREE';
  const isPaid = plan === 'PREMIUM';
  return {
    plan,
    isPaid,
    features: new Set(isPaid ? PREMIUM_FEATURES : []),
    limits: PLAN_LIMITS[plan],
    planSource: site.planSource ?? null,
  };
}
