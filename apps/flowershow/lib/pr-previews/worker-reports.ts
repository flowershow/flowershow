import { getSiteUrl } from '@/lib/get-site-url';
import prisma from '@/server/db';
import {
  failedComment,
  type PreviewFailure,
  REMOVED_COMMENT,
  readyComment,
} from './comment';
import { endPreviews } from './end-previews';
import {
  GitHubApiError,
  getPullRequest,
  listChangedFiles,
  type PullRequestRef,
  writeComment,
} from './github';
import { prPreviewsBlocked } from './settings';

const previewSelect = {
  id: true,
  projectName: true,
  subdomain: true,
  customDomain: true,
  rootDir: true,
  user: { select: { username: true } },
  previewOfId: true,
  previewPrNumber: true,
  previewHeadSha: true,
  previewOf: {
    select: {
      plan: true,
      privacyMode: true,
      prPreviews: true,
      ghBranch: true,
      installationRepository: {
        select: {
          repositoryFullName: true,
          installation: { select: { installationId: true } },
        },
      },
    },
  },
} as const;

/** The preview, if `publishId` is still its current build and it hasn't ended. */
function findCurrent(siteId: string, publishId: string) {
  return prisma.site.findFirst({
    where: {
      id: siteId,
      previewPublishId: publishId,
      previewPrNumber: { not: null },
      expiresAt: { gt: new Date() },
    },
    select: previewSelect,
  });
}

type Preview = NonNullable<Awaited<ReturnType<typeof findCurrent>>>;

function pullRequestRef(preview: Preview): PullRequestRef | null {
  const repo = preview.previewOf?.installationRepository;
  if (!repo || preview.previewPrNumber === null) return null;
  return {
    installationId: repo.installation.installationId.toString(),
    repository: repo.repositoryFullName,
    number: preview.previewPrNumber,
  };
}

/** A build finished or failed: say so on the pull request. */
export async function reportBuild(report: {
  siteId: string;
  publishId: string;
  failure?: PreviewFailure;
}): Promise<void> {
  const { siteId, publishId, failure } = report;
  // An older build, or one that ended since, has nothing to say.
  const preview = await findCurrent(siteId, publishId);
  const ref = preview && pullRequestRef(preview);
  if (!preview?.previewOfId || !preview.previewHeadSha || !ref) return;

  const siteUrl = getSiteUrl(preview);
  const headSha = preview.previewHeadSha;
  let body: string;
  if (failure) {
    const hasPages = await prisma.blob.count({ where: { siteId } });
    body = failedComment({
      siteUrl: hasPages > 0 ? siteUrl : null,
      headSha,
      failure,
    });
  } else {
    const [pages, failed] = await Promise.all([
      changedPages(preview, ref),
      prisma.publishFile.findMany({
        where: { publishId, status: { in: ['error', 'expired'] } },
        select: { path: true },
        orderBy: { path: 'asc' },
      }),
    ]);
    body = readyComment({
      siteUrl,
      headSha,
      pages,
      failedPaths: failed.map((f) => f.path),
    });
  }
  await writeComment(ref, preview.previewOfId, body);
  if (failure) {
    // This build is over: its finalizer must not call it ready afterwards.
    await prisma.site.updateMany({
      where: { id: siteId, previewPublishId: publishId },
      data: { previewPublishId: null },
    });
  }

  // Closed while we were writing: don't leave "ready" as the last word.
  const now = await prisma.site.findUnique({
    where: { id: siteId },
    select: { expiresAt: true },
  });
  if (!now?.expiresAt || now.expiresAt <= new Date()) {
    await writeComment(ref, preview.previewOfId, REMOVED_COMMENT);
  }
}

async function changedPages(preview: Preview, ref: PullRequestRef) {
  const root = (preview.rootDir ?? '').replace(/^(.?\/)+|\/+$/g, '');
  const prefix = root ? `${root}/` : '';
  const paths = (await listChangedFiles(ref))
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length));
  const blobs = await prisma.blob.findMany({
    where: { siteId: preview.id, path: { in: paths }, appPath: { not: null } },
    select: { path: true, appPath: true, metadata: true },
    orderBy: { path: 'asc' },
  });
  return blobs.flatMap(({ path, appPath, metadata }) =>
    appPath && (metadata as { publish?: unknown } | null)?.publish !== false
      ? [{ path, appPath }]
      : [],
  );
}

/**
 * Nightly: end previews whose pull request is no longer open or whose site no
 * longer has previews. Catches events that GitHub sent and we failed to handle.
 */
export async function endStalePreviews(): Promise<{ ended: number }> {
  const previews = await prisma.site.findMany({
    where: { previewPrNumber: { not: null }, expiresAt: { gt: new Date() } },
    select: previewSelect,
  });
  let ended = 0;
  for (const preview of previews) {
    if (!(await isStale(preview))) continue;
    await endPreviews({ id: preview.id });
    ended++;
    const ref = pullRequestRef(preview);
    if (!ref || !preview.previewOfId) continue;
    await writeComment(ref, preview.previewOfId, REMOVED_COMMENT, {
      onlyIfExists: true,
    }).catch((error: unknown) =>
      console.error(`Could not update the comment of ${preview.id}`, error),
    );
  }
  return { ended };
}

async function isStale(preview: Preview): Promise<boolean> {
  const live = preview.previewOf;
  const ref = pullRequestRef(preview);
  if (!live?.prPreviews || !ref || prPreviewsBlocked(live) !== null)
    return true;
  try {
    const pr = await getPullRequest(ref);
    return !pr.open || pr.baseBranch !== live.ghBranch;
  } catch (error) {
    // Gone or out of reach: end it. Anything else (an outage): check tomorrow.
    return error instanceof GitHubApiError && error.status === 404;
  }
}
