import type { Prisma } from '@prisma/client';
import { revalidateTag } from 'next/cache';
import { setSiteRestricted } from '@/lib/restricted-site-markers';
import prisma from '@/server/db';

/**
 * Take previews offline now. Their address stops resolving, every access check
 * refuses them (they become members-only), their files on the bucket domain
 * close, and a build still running stops at its next batch. The worker's
 * nightly job deletes what is left. Only ever matches previews. Returns their ids.
 */
export async function endPreviews(
  where: Pick<Prisma.SiteWhereInput, 'id' | 'previewOfId' | 'userId'>,
): Promise<string[]> {
  const previews = await prisma.site.findMany({
    where: { ...where, previewPrNumber: { not: null } },
    select: { id: true },
  });
  const ids = previews.map((p) => p.id);
  if (ids.length === 0) return ids;
  await prisma.site.updateMany({
    where: {
      id: { in: ids },
      previewPrNumber: { not: null },
    },
    data: {
      expiresAt: new Date(),
      privacyMode: 'MEMBERS',
      previewPublishId: null,
    },
  });
  await Promise.all(
    ids.map(async (id) => {
      revalidateTag(id);
      // The nightly job deletes the files anyway, so don't fail the caller.
      await setSiteRestricted(id, true).catch((error: unknown) =>
        console.error(`Could not close the files of preview ${id}`, error),
      );
    }),
  );
  return ids;
}
