import { fetchFile } from '@/lib/content-store';
import type { SiteConfig } from '@/components/types';

/**
 * The site's config.json, or null when it is missing or not valid JSON. A
 * storage error throws, so callers never cache "no config" because of one.
 */
export async function readConfigFile(
  siteId: string,
): Promise<SiteConfig | null> {
  const text = await fetchFile({ projectId: siteId, path: 'config.json' });
  if (!text) return null;
  try {
    return JSON.parse(text) as SiteConfig;
  } catch {
    return null;
  }
}
