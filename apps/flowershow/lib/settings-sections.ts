import type { Plan, PlanSource } from '@prisma/client';
import { getEntitlements } from '@/lib/entitlements';
import { isMembersOnly } from '@/lib/privacy-mode';
import type { SiteRole } from '@/lib/site-authz';

/** Which owner-only settings sections to render. Editors see none of them. */
export function ownerSectionVisibility(role: string) {
  const isOwner = role === 'owner';
  return { billing: isOwner, danger: isOwner };
}

/**
 * The owner's banner on a members-only site whose Premium has lapsed: the site
 * stays closed, and only the owner can read it. Null for everyone else.
 */
export function lapsedReadersMessage(
  site: {
    privacyMode: string;
    plan?: Plan | null;
    planSource?: PlanSource | null;
  },
  access: SiteRole,
): string | null {
  if (
    access === 'owner' &&
    isMembersOnly(site.privacyMode) &&
    !getEntitlements(site).isPaid
  ) {
    return 'Premium has lapsed, so only you can read this site until you renew.';
  }
  return null;
}
