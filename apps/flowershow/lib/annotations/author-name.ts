import type { PrismaClient } from '@prisma/client';
import { isMembersOnly } from '@/lib/privacy-mode';
import { ANNOTATION_LIMITS } from './limits';

/**
 * The name a members-only site shows on an account's notes, replies and
 * resolves: the account's name, else its username (never the email), capped
 * at the annotation name limit. Null if the account no longer exists.
 */
export async function accountAuthorName(
  db: Pick<PrismaClient, 'user'>,
  userId: string,
): Promise<string | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { name: true, username: true },
  });
  if (!user) return null;
  return (user.name?.trim() || user.username).slice(0, ANNOTATION_LIMITS.name);
}

/**
 * `resolvedBy` for a moderator's resolve (bulk route, dashboard): the acting
 * account's name on a members-only site, null elsewhere (as before).
 */
export async function moderatorResolvedBy(
  db: Pick<PrismaClient, 'user'>,
  site: { privacyMode: string },
  userId: string,
): Promise<string | null> {
  return isMembersOnly(site.privacyMode) ? accountAuthorName(db, userId) : null;
}
