import type { PostHog } from 'posthog-node';
import { env } from '@/env.mjs';
import { deleteProject } from '@/lib/content-store';
import { removeDomainAndVariantFromVercelProject } from '@/lib/domains';
import { deleteSiteCollection } from '@/lib/typesense';

/**
 * Deletes everything a site keeps outside the database: its files and its
 * search index. Throws if any of it is left. Safe to repeat, so call it before
 * deleting the site's row: a failure can then be retried.
 */
export async function deleteSiteContent(siteId: string) {
  await deleteProject(siteId);
  await deleteSiteCollection(siteId);
}

/**
 * Call after the site's row is deleted. Deletes the content again, for files
 * that a publish still running added meanwhile, and releases the custom
 * domain. The site is gone by now, so failures are reported, not thrown.
 */
export async function finishSiteDeletion(
  { id, customDomain }: { id: string; customDomain: string | null },
  posthog: Pick<PostHog, 'captureException'>,
) {
  const results = await Promise.allSettled([
    deleteSiteContent(id),
    customDomain && env.NEXT_PUBLIC_VERCEL_ENV === 'production'
      ? removeDomainAndVariantFromVercelProject(customDomain)
      : null,
  ]);
  for (const result of results) {
    if (result.status === 'fulfilled') continue;
    console.error(`Clean-up of deleted site ${id} failed`, result.reason);
    posthog.captureException(result.reason, 'system', {
      operation: 'finish_site_deletion',
      siteId: id,
      customDomain,
    });
  }
}
