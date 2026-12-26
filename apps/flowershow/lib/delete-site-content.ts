import { deleteProject } from '@/lib/content-store';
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
