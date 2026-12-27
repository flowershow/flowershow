import type { ListGitHubInstallationsResponse } from '@flowershow/api-contract';
import { type NextRequest, NextResponse } from 'next/server';
import { checkCliVersion, validateAccessToken } from '@/lib/cli-auth';
import { githubAppInstallUrl } from '@/lib/github-install-url';
import PostHogClient from '@/lib/server-posthog';
import prisma from '@/server/db';

/**
 * GET /api/user/github-installations
 * The caller's GitHub App installations and the repositories they cover.
 */
export async function GET(request: NextRequest) {
  try {
    const versionError = checkCliVersion(request);
    if (versionError) return versionError;

    const auth = await validateAccessToken(request);
    if (!auth?.userId) {
      return NextResponse.json(
        { error: 'unauthorized', message: 'Not authenticated' },
        { status: 401 },
      );
    }

    const installations = await prisma.gitHubInstallation.findMany({
      where: { userId: auth.userId },
      select: {
        accountLogin: true,
        accountType: true,
        suspendedAt: true,
        repositories: {
          select: { repositoryFullName: true, isPrivate: true },
          orderBy: { repositoryFullName: 'asc' },
        },
      },
      orderBy: { accountLogin: 'asc' },
    });

    return NextResponse.json({
      installations: installations.map((i) => ({
        account: i.accountLogin,
        accountType: i.accountType,
        suspended: i.suspendedAt !== null,
        repositories: i.repositories.map((r) => ({
          fullName: r.repositoryFullName,
          isPrivate: r.isPrivate,
        })),
      })),
      installUrl: githubAppInstallUrl(),
    } satisfies ListGitHubInstallationsResponse);
  } catch (error) {
    console.error('Error listing GitHub installations:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'GET /api/user/github-installations',
    });
    await posthog.shutdown();
    return NextResponse.json(
      { error: 'internal_error', message: 'Failed to list repositories' },
      { status: 500 },
    );
  }
}
