import {
  CreateSiteFromGitHubRequestSchema,
  type CreateSiteFromGitHubResponse,
  type GitHubAccessError,
} from '@flowershow/api-contract';
import { Prisma } from '@prisma/client';
import { type NextRequest, NextResponse } from 'next/server';
import {
  checkCliVersion,
  getClientInfo,
  validateAccessToken,
} from '@/lib/cli-auth';
import { triggerGitHubSyncWorkflow } from '@/lib/cloudflare-worker';
import { createUserSite } from '@/lib/create-site';
import {
  checkRepoSource,
  findRepoAccess,
  normalizeRootDir,
  parseRepository,
  type RepoAccess,
} from '@/lib/github-site-source';
import PostHogClient from '@/lib/server-posthog';
import { SITE_CREATE_LIMIT_MESSAGE } from '@/lib/site-create-limit';
import { siteApiUrl } from '@/lib/site-host';
import { validateSiteName } from '@/lib/validate-site-name';
import prisma from '@/server/db';

const errorJson = (status: number, error: string, message: string) =>
  NextResponse.json({ error, message }, { status });

type GrantedRepo = Extract<RepoAccess, { ok: true }>;

/** What the caller asked for; undefined where they left it to us. */
type Wanted = {
  branch: string | undefined;
  rootDir: string | null | undefined;
};

/**
 * POST /api/sites/github
 * Create a site connected to a GitHub repository and start its first sync.
 */
export async function POST(request: NextRequest) {
  try {
    const versionError = checkCliVersion(request);
    if (versionError) return versionError;

    const auth = await validateAccessToken(request);
    if (!auth?.userId) {
      return errorJson(401, 'unauthorized', 'Not authenticated');
    }
    const userId = auth.userId;

    const parsed = CreateSiteFromGitHubRequestSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'invalid_request',
          error_description: parsed.error.message,
          message:
            'Send JSON with the repository, e.g. {"repository":"owner/repo"}',
        },
        { status: 400 },
      );
    }

    const repository = parseRepository(parsed.data.repository);
    if (!repository) {
      return errorJson(
        400,
        'invalid_repository',
        'Give the repository as owner/repo, e.g. octocat/notes.',
      );
    }
    const rootDir =
      parsed.data.rootDir === undefined
        ? undefined
        : normalizeRootDir(parsed.data.rootDir);
    if (rootDir === undefined && parsed.data.rootDir !== undefined) {
      return errorJson(
        400,
        'invalid_root_dir',
        'Give the folder as a path inside the repository, e.g. docs/site.',
      );
    }
    const wanted: Wanted = { branch: parsed.data.branch, rootDir };

    const access = await findRepoAccess(userId, repository);
    if (!access.ok) {
      return NextResponse.json(
        {
          error: access.code,
          message: access.message,
          installUrl: access.installUrl,
        } satisfies GitHubAccessError,
        { status: 409 },
      );
    }

    const validName = validateSiteName(
      parsed.data.name ?? access.fullName.split('/')[1]!,
    );
    if (!validName.ok) {
      return errorJson(400, 'invalid_project_name', validName.error);
    }
    const siteName = validName.name;

    const existing = await resumeExistingSite(userId, siteName, access, wanted);
    if (existing) return existing;

    const source = await checkRepoSource(
      access,
      wanted.branch,
      wanted.rootDir ?? null,
    );
    if (!source.ok) {
      return errorJson(
        source.code === 'github_unavailable' ? 502 : 400,
        source.code,
        source.message,
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, username: true, email: true, name: true },
    });
    if (!user) return errorJson(404, 'user_not_found', 'User not found');

    let site: Awaited<ReturnType<typeof createUserSite>>;
    try {
      site = await createUserSite(user, siteName, {
        ghRepository: access.fullName,
        ghBranch: source.branch,
        rootDir: wanted.rootDir ?? null,
        installationRepositoryId: access.rowId,
      });
    } catch (error) {
      // The same request at the same moment got there first.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const winner = await resumeExistingSite(
          userId,
          siteName,
          access,
          wanted,
        );
        if (winner) return winner;
      }
      throw error;
    }
    if (!site) return errorJson(429, 'rate_limited', SITE_CREATE_LIMIT_MESSAGE);

    const posthog = PostHogClient();
    posthog.capture({
      distinctId: userId,
      event: 'site_created',
      properties: {
        siteId: site.id,
        source: 'github',
        ...getClientInfo(request),
      },
    });
    await posthog.shutdown();

    return await syncAndRespond(site.id, access, true);
  } catch (error) {
    console.error('Error creating a site from GitHub:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'POST /api/sites/github',
      ...getClientInfo(request),
    });
    await posthog.shutdown();
    return errorJson(500, 'internal_error', 'Failed to create site');
  }
}

/**
 * The response when the user already has a site called `siteName`: sync it
 * again if it is this repository with these settings, refuse otherwise. Null
 * when the name is free. A site is never switched to a repository here,
 * because the sync would replace its content.
 */
async function resumeExistingSite(
  userId: string,
  siteName: string,
  access: GrantedRepo,
  wanted: Wanted,
): Promise<NextResponse | null> {
  const site = await prisma.site.findFirst({
    where: { userId, projectName: siteName },
    select: {
      id: true,
      ghRepository: true,
      ghBranch: true,
      rootDir: true,
      installationRepositoryId: true,
      installationRepository: { select: { repositoryId: true } },
    },
  });
  if (!site) return null;

  const sameRepo = site.installationRepository
    ? site.installationRepository.repositoryId === access.repositoryId
    : site.ghRepository?.toLowerCase() === access.fullName.toLowerCase();
  const sameSettings =
    Boolean(site.ghBranch) &&
    (wanted.branch === undefined || wanted.branch === site.ghBranch) &&
    (wanted.rootDir === undefined ||
      wanted.rootDir === (normalizeRootDir(site.rootDir ?? '') ?? null));
  if (!sameRepo || !sameSettings) {
    return errorJson(
      409,
      'site_exists',
      sameRepo
        ? `Your site "${siteName}" already publishes ${access.fullName} with another branch or folder. Choose another name, or change it in the site's settings.`
        : `You already have a site named "${siteName}". Choose another name.`,
    );
  }

  // Without this link pushes don't reach the site. It is lost when the app is
  // uninstalled and installed again.
  if (!site.installationRepositoryId) {
    await prisma.site.update({
      where: { id: site.id },
      data: {
        installationRepositoryId: access.rowId,
        ghRepository: access.fullName,
      },
    });
  }
  return syncAndRespond(site.id, access, false);
}

async function syncAndRespond(
  siteId: string,
  access: GrantedRepo,
  created: boolean,
): Promise<NextResponse> {
  // Read back: the account's plan has been applied to a new site by now.
  const site = await prisma.site.findUniqueOrThrow({
    where: { id: siteId },
    select: {
      id: true,
      projectName: true,
      subdomain: true,
      customDomain: true,
      customDomainLiveAt: true,
      plan: true,
      ghBranch: true,
      rootDir: true,
    },
  });
  const branch = site.ghBranch!;
  try {
    await triggerGitHubSyncWorkflow({
      siteId,
      ghRepository: access.fullName,
      ghBranch: branch,
      rootDir: site.rootDir,
      githubInstallationId: access.githubInstallationId,
    });
  } catch (error) {
    console.error('Could not start a GitHub sync:', error);
    return errorJson(
      502,
      'sync_failed',
      `The site "${site.projectName}" exists, but its sync from GitHub didn't start. Run this again to retry.`,
    );
  }
  return NextResponse.json(
    {
      site: {
        id: site.id,
        projectName: site.projectName,
        url: siteApiUrl(site),
        plan: site.plan,
        repository: access.fullName,
        branch,
        rootDir: site.rootDir,
      },
      created,
    } satisfies CreateSiteFromGitHubResponse,
    { status: created ? 201 : 200 },
  );
}
