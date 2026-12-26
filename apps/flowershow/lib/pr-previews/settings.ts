import type { Plan, Prisma } from '@prisma/client';
import { Feature, getEntitlements } from '@/lib/entitlements';
import { isRestricted } from '@/lib/privacy-mode';

/** Open previews one site may have at a time. */
export const MAX_OPEN_PREVIEWS = 10;
/** A preview goes away this long after the last push. */
export const PREVIEW_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const prPreviewSettingsSelect = {
  userId: true,
  plan: true,
  privacyMode: true,
  prPreviews: true,
  installationRepositoryId: true,
  installationRepository: {
    select: {
      repositoryFullName: true,
      installation: { select: { installationId: true } },
    },
  },
} as const satisfies Prisma.SiteSelect;

/** Why this site can't have previews, in words for its owner, or null. */
export function prPreviewsBlocked(site: {
  plan: Plan;
  privacyMode: string;
  installationRepository: object | null;
}): string | null {
  if (!getEntitlements(site).features.has(Feature.PrPreviews)) {
    return 'Pull request previews need a Premium plan';
  }
  if (isRestricted(site.privacyMode)) {
    return 'Pull request previews are only for sites that everyone can read';
  }
  if (!site.installationRepository) {
    return 'Connect the site to a GitHub repository first';
  }
  return null;
}
