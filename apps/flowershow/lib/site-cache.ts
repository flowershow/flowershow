import { unstable_cache } from 'next/cache';
import { cache } from 'react';
import prisma from '@/server/db';

/**
 * Off: every entry lasts 60 seconds and is purged by tag, as before versions.
 * Switching it off is always safe.
 */
export const VERSIONED_SITE_CACHE = true;

/** Without a version, changes show when the entry expires or its tag is purged. */
const UNVERSIONED_SECONDS = 60;
/**
 * With one, a change shows at once. This only limits how long a wrong entry
 * could live, should some input ever change without changing the version.
 */
const VERSIONED_SECONDS = 60 * 60;

/** Different for every deployment: new code must not read old code's entries. */
const DEPLOY = process.env.VERCEL_URL ?? '';

/**
 * Next serves an expired entry once more, however old it is. Without a version
 * the current minute is in the key instead, so a failed lookup can't bring back
 * a page from days ago.
 */
const currentMinute = () =>
  `minute-${Math.floor(Date.now() / (UNVERSIONED_SECONDS * 1000))}`;

/** The site's version id, read once per page render; null if there is none. */
const readSiteVersion = cache(
  async (siteId: string): Promise<string | null> => {
    try {
      const row = await prisma.siteVersion.findUnique({ where: { siteId } });
      return row?.version ?? null;
    } catch (error) {
      console.error('Site version lookup failed', { siteId, error });
      return null;
    }
  },
);

/**
 * Cache data built only from one site's files, pages, links, tags, settings and
 * owner's username. Database triggers change the site's version whenever one of
 * those changes (migration 20261227120000_site_version), so a change shows on
 * the next view. Anything else `fn` reads needs a trigger too.
 *
 * - `name`: unique per call site; two reads with one name would share entries.
 * - `deps`: every value `fn` uses from outside, such as the procedure's input
 *   and a site row loaded earlier. They are part of the key.
 * - A throw is never cached. Let storage errors throw, and fall back outside.
 * - Check access before calling this, never inside `fn`.
 */
export async function siteCache<T>(
  fn: () => Promise<T>,
  options: { siteId: string; name: string; deps: unknown[]; tags?: string[] },
): Promise<T> {
  const { siteId, name, deps, tags = [] } = options;
  const version = VERSIONED_SITE_CACHE ? await readSiteVersion(siteId) : null;
  const state = version ?? (VERSIONED_SITE_CACHE ? currentMinute() : '');
  return unstable_cache(
    fn,
    [name, siteId, JSON.stringify(deps), state, DEPLOY],
    {
      revalidate: version ? VERSIONED_SECONDS : UNVERSIONED_SECONDS,
      tags: [siteId, ...tags],
    },
  )();
}
