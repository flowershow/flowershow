import prisma from '@/server/db';

/** A sync lists its files within this time, unless it crashed first. */
const PLANNING_MS = 2 * 60 * 1000;
/** Waiting out GitHub's rate limits can take hours. */
const UPLOADING_MS = 6 * 60 * 60 * 1000;

/** Whether a publish of the site is still planning or uploading. */
export async function isSyncRunning(siteId: string): Promise<boolean> {
  const running = await prisma.publish.findFirst({
    where: {
      siteId,
      completedAt: null,
      // A crashed sync can stay open without ever listing files.
      OR: [
        { startedAt: { gt: new Date(Date.now() - PLANNING_MS) } },
        {
          startedAt: { gt: new Date(Date.now() - UPLOADING_MS) },
          files: { some: { status: 'uploading' } },
        },
      ],
    },
    select: { id: true },
  });
  return running !== null;
}
