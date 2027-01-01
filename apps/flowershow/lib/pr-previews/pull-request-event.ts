import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { triggerGitHubSyncWorkflow } from '@/lib/cloudflare-worker';
import { fetchFile } from '@/lib/content-store';
import { isPathVisible } from '@/lib/path-validator';
import { setSiteRestricted } from '@/lib/restricted-site-markers';
import { createSiteCollection } from '@/lib/typesense';
import prisma from '@/server/db';
import { previewSubdomain } from './address';
import { LIMIT_COMMENT, REMOVED_COMMENT } from './comment';
import { endPreviews } from './end-previews';
import {
  getPullRequest,
  listChangedFiles,
  MAX_LISTED_FILES,
  type PullRequest,
  type PullRequestRef,
  writeComment,
} from './github';
import { reportBuild } from './worker-reports';
import {
  MAX_OPEN_PREVIEWS,
  PREVIEW_TTL_MS,
  prPreviewsBlocked,
} from './settings';

type PullRequestEvent = {
  action: string;
  installation?: { id: number };
  repository?: { id: number; full_name: string };
  pull_request?: { number: number };
};

const BUILD_ACTIONS = ['opened', 'reopened', 'synchronize'];
/** Their pull requests change dependencies, not content, and could use up the limit. */
const IGNORED_AUTHORS = ['dependabot[bot]', 'renovate[bot]'];

const liveSiteSelect = {
  id: true,
  userId: true,
  subdomain: true,
  ghBranch: true,
  rootDir: true,
  plan: true,
  planSource: true,
  privacyMode: true,
  configJson: true,
  syntaxMode: true,
  enableSearch: true,
  enableRss: true,
  showSidebar: true,
  showBuiltWithButton: true,
  showRawLink: true,
  installationRepository: { select: { id: true } },
} as const satisfies Prisma.SiteSelect;

type LiveSite = Prisma.SiteGetPayload<{ select: typeof liveSiteSelect }>;

/**
 * Build, update or remove the previews of a pull request. The event only says
 * which pull request to look at: its state and commit are read from GitHub,
 * because events can arrive late, twice or out of order.
 */
export async function handlePullRequestEvent(event: PullRequestEvent) {
  const { action, installation, repository, pull_request } = event;
  if (!installation || !repository || !pull_request) return;
  if (action !== 'closed' && !BUILD_ACTIONS.includes(action)) return;

  const sites = await prisma.site.findMany({
    where: {
      installationRepository: {
        repositoryId: BigInt(repository.id),
        installation: { installationId: BigInt(installation.id) },
      },
      OR: [
        { prPreviews: true },
        { previews: { some: { previewPrNumber: pull_request.number } } },
      ],
    },
    select: {
      ...liveSiteSelect,
      prPreviews: true,
      previews: {
        where: { previewPrNumber: pull_request.number },
        select: { id: true },
      },
    },
  });
  if (sites.length === 0) return;

  const ref: PullRequestRef = {
    installationId: String(installation.id),
    repository: repository.full_name,
    number: pull_request.number,
  };
  const pr = await getPullRequest(ref);
  if (!pr.open) {
    await settleAll(sites, (site) => removePreview(site.id, ref));
    return;
  }
  if (action === 'closed') return; // reopened since; its own event builds it
  if (pr.fromFork || IGNORED_AUTHORS.includes(pr.author)) return;

  const buildable = sites.filter(
    (site) =>
      site.prPreviews &&
      site.ghBranch === pr.baseBranch &&
      prPreviewsBlocked(site) === null,
  );
  // Moved to another base branch since: pushes no longer update the preview.
  const moved = sites.filter(
    (site) => site.previews.length > 0 && site.ghBranch !== pr.baseBranch,
  );
  const changed = buildable.length > 0 ? await listChangedFiles(ref) : [];
  await settleAll([...moved, ...buildable], async (site) => {
    if (site.ghBranch !== pr.baseBranch) {
      await removePreview(site.id, ref);
    } else if (
      // An existing preview is always updated, even if its content changes are gone.
      site.previews.length > 0 ||
      changesSite(changed, site.rootDir, await readLiveConfig(site.id))
    ) {
      await buildPreview(site, ref, pr);
    }
  });
}

/** One site's failure must not stop the others; the first error is reported. */
async function settleAll<T>(items: T[], run: (item: T) => Promise<void>) {
  const results = await Promise.allSettled(items.map(run));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

/**
 * The published config.json: the only place the sync takes contentInclude and
 * contentExclude from. Unreadable counts as empty, so the pull request is built.
 */
async function readLiveConfig(siteId: string): Promise<unknown> {
  try {
    const file = await fetchFile({ projectId: siteId, path: 'config.json' });
    return file ? JSON.parse(file) : {};
  } catch {
    return {};
  }
}

/** Does any changed file belong to the site, going by its live config? */
export function changesSite(
  changed: string[],
  rootDir: string | null,
  liveConfig: unknown,
) {
  if (changed.length >= MAX_LISTED_FILES) return true; // the list may be cut
  const root = (rootDir ?? '').replace(/^(.?\/)+|\/+$/g, '');
  const prefix = root ? `${root}/` : '';
  const config = (liveConfig ?? {}) as Record<string, unknown>;
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  return changed.some(
    (path) =>
      path.startsWith(prefix) &&
      isPathVisible(
        path.slice(prefix.length),
        list(config.contentInclude),
        list(config.contentExclude),
      ),
  );
}

async function removePreview(liveSiteId: string, ref: PullRequestRef) {
  const preview = await prisma.site.findFirst({
    where: { previewOfId: liveSiteId, previewPrNumber: ref.number },
    select: { id: true },
  });
  if (preview) await endPreviews({ id: preview.id });
  await writeComment(ref, liveSiteId, REMOVED_COMMENT, { onlyIfExists: true });
}

async function buildPreview(
  site: LiveSite,
  ref: PullRequestRef,
  pr: PullRequest,
) {
  const open = await prisma.site.count({
    where: {
      previewOfId: site.id,
      previewPrNumber: { not: ref.number },
      expiresAt: { gt: new Date() },
    },
  });
  if (open >= MAX_OPEN_PREVIEWS) {
    await writeComment(ref, site.id, LIMIT_COMMENT);
    return;
  }

  const publishId = randomUUID();
  const previewId = await savePreview(site, ref.number, pr.headSha, publishId);
  // Search is a nicety: a preview without it still shows the pages.
  await createSiteCollection(previewId).catch((error: unknown) =>
    console.error(`No search for preview ${previewId}`, error),
  );
  let startError: unknown;
  try {
    await setSiteRestricted(previewId, false);
    await triggerGitHubSyncWorkflow({
      siteId: previewId,
      ghRepository: ref.repository,
      ghBranch: pr.headSha,
      rootDir: site.rootDir,
      gitCommitSha: pr.headSha,
      gitCommitMessage: `Pull request #${ref.number}`,
      githubInstallationId: ref.installationId,
      previewPublishId: publishId,
    });
  } catch (error) {
    startError = error; // reported below, unless the preview has to go anyway
  }

  // It may have closed, or the site changed, while we were setting this up.
  const [now, live] = await Promise.all([
    getPullRequest(ref),
    prisma.site.findUnique({
      where: { id: site.id },
      select: { ...liveSiteSelect, prPreviews: true },
    }),
  ]);
  if (
    !now.open ||
    !live?.prPreviews ||
    now.baseBranch !== live.ghBranch ||
    prPreviewsBlocked(live) !== null
  ) {
    await removePreview(site.id, ref);
  } else if (now.headSha !== pr.headSha) {
    // A newer push came in, and its event may have run before this one's.
    await buildPreview(site, ref, now);
  } else if (startError) {
    await reportBuild({ siteId: previewId, publishId, failure: 'failed' });
    throw startError;
  }
}

/** Create the preview's row or point it at the new commit. Returns its id. */
async function savePreview(
  site: LiveSite,
  prNumber: number,
  headSha: string,
  publishId: string,
): Promise<string> {
  const subdomain = previewSubdomain(site, prNumber);
  // Copied on every build, so the preview looks like the live site does now.
  const data = {
    rootDir: site.rootDir,
    plan: site.plan,
    planSource: site.planSource,
    configJson: site.configJson ?? Prisma.JsonNull,
    syntaxMode: site.syntaxMode,
    enableSearch: site.enableSearch,
    enableRss: site.enableRss,
    showSidebar: site.showSidebar,
    showBuiltWithButton: site.showBuiltWithButton,
    showRawLink: site.showRawLink,
    privacyMode: 'PUBLIC',
    expiresAt: new Date(Date.now() + PREVIEW_TTL_MS),
    previewHeadSha: headSha,
    previewPublishId: publishId,
  } as const;
  const upsert = () =>
    prisma.site.upsert({
      where: {
        previewOfId_previewPrNumber: {
          previewOfId: site.id,
          previewPrNumber: prNumber,
        },
      },
      update: data,
      create: {
        ...data,
        userId: site.userId,
        subdomain,
        // The public lookup by owner and site name must not reveal the address.
        projectName: subdomain,
        isTemporary: true,
        previewOfId: site.id,
        previewPrNumber: prNumber,
      },
      select: { id: true },
    });
  try {
    return (await upsert()).id;
  } catch (error) {
    // Two events created it at the same moment: the second one updates it.
    if ((error as { code?: string }).code !== 'P2002') throw error;
    return (await upsert()).id;
  }
}
