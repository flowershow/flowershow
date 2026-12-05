import { GitHubAppCallbackQuerySchema } from '@flowershow/api-contract';
import { jwtVerify } from 'jose';
import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import { env } from '@/env.mjs';
import { getInstallationToken } from '@/lib/github';
import { flushLogs, log, SeverityNumber } from '@/lib/otel-logger';
import PostHogClient from '@/lib/server-posthog';
import prisma from '@/server/db';

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const protocol = isSecure ? 'https' : 'http';

interface GitHubInstallation {
  id: number;
  account: {
    id: number;
    login: string;
    type: 'User' | 'Organization';
  };
  repository_selection: 'all' | 'selected';
  suspended_at: string | null;
  suspended_by: string | null;
}

interface GitHubRepository {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
}

/**
 * Handle GitHub App installation callback
 * GET /api/github-app/callback
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const parsedQuery = GitHubAppCallbackQuerySchema.safeParse({
      installation_id: searchParams.get('installation_id') ?? undefined,
      setup_action: searchParams.get('setup_action') ?? undefined,
      state: searchParams.get('state') ?? undefined,
    });

    // An org member who is not an owner can only *request* the app. GitHub
    // then redirects here with setup_action=request and no installation_id.
    // Nothing is installed yet, so store nothing and call nothing: just tell
    // the user an owner has to approve it.
    if (parsedQuery.success && parsedQuery.data.setup_action === 'request') {
      log('GET /api/github-app/callback', SeverityNumber.INFO, {
        setup_action: 'request',
      });
      const requestUrl = new URL(
        '/api/github-app/callback-success',
        `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`,
      );
      requestUrl.searchParams.set('setup_action', 'request');
      return NextResponse.redirect(requestUrl.toString());
    }

    if (
      !parsedQuery.success ||
      !parsedQuery.data.installation_id ||
      !parsedQuery.data.state
    ) {
      return NextResponse.redirect(
        `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}?error=missing_installation_id`,
      );
    }

    const { setup_action: setupAction } = parsedQuery.data;
    const installationId: string = parsedQuery.data.installation_id;
    const state: string = parsedQuery.data.state;

    // Verify the JWT token from state parameter to get user ID
    let userId: string;
    try {
      const secret = new TextEncoder().encode(env.NEXTAUTH_SECRET);
      const { payload } = await jwtVerify(state, secret);
      userId = payload.userId as string;

      if (!userId) {
        throw new Error('Invalid token payload');
      }
    } catch (error) {
      console.error('Failed to verify state token:', error);
      return NextResponse.redirect(
        `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}?error=invalid_state`,
      );
    }

    // Generate GitHub App JWT for authenticating as the app itself
    const now = Math.floor(Date.now() / 1000);
    const jwtPayload = {
      iat: now,
      exp: now + 600, // 10 minutes
      iss: env.GITHUB_APP_ID,
    };
    const privateKey = Buffer.from(
      env.GITHUB_APP_PRIVATE_KEY,
      'base64',
    ).toString('utf8');
    const appJWT = jwt.sign(jwtPayload, privateKey, {
      algorithm: 'RS256',
    });

    // Fetch installation details using GitHub App JWT
    const installationResponse = await fetch(
      `https://api.github.com/app/installations/${installationId}`,
      {
        headers: {
          Authorization: `Bearer ${appJWT}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      },
    );

    if (!installationResponse.ok) {
      throw new Error(
        `Failed to fetch installation: ${installationResponse.statusText}`,
      );
    }

    const installation =
      (await installationResponse.json()) as GitHubInstallation;

    // Note: GitHub already verified user has access to this installation during the app flow
    // The same installation can be linked to multiple Flowershow users.
    // Upsert (not find-then-create): the `installation.created` webhook races
    // this callback on fresh installs and upserts the same (installationId, userId) row.
    const where = {
      installationId_userId: {
        installationId: BigInt(installation.id),
        userId: userId,
      },
    };
    const existing = await prisma.gitHubInstallation.findUnique({
      where,
      select: { id: true },
    });
    const metadata = {
      accountType: installation.account.type,
      accountLogin: installation.account.login,
      accountId: BigInt(installation.account.id),
      suspendedAt: installation.suspended_at
        ? new Date(installation.suspended_at)
        : null,
      suspendedBy: installation.suspended_by,
    };
    const dbInstallation = await prisma.gitHubInstallation.upsert({
      where,
      update: { ...metadata, updatedAt: new Date() },
      create: {
        ...metadata,
        installationId: BigInt(installation.id),
        userId: userId,
      },
    });

    if (existing) {
      console.log(
        `Updated existing installation link: Installation ${installation.id} → User ${userId}`,
      );
    } else {
      console.log(
        `Created new installation link: Installation ${installation.id} → User ${userId}`,
      );
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: userId,
        event: 'github_installation_linked',
        properties: {
          installationId: installation.id,
          accountType: installation.account.type,
          accountLogin: installation.account.login,
        },
      });
      await posthog.shutdown();
    }

    // Get installation access token for fetching repositories
    const installationAccessToken = await getInstallationToken(
      dbInstallation.id,
    );

    // Fetch all accessible repositories using installation access token with pagination
    let allRepositories: GitHubRepository[] = [];
    let page = 1;
    let hasMorePages = true;

    while (hasMorePages) {
      const reposResponse = await fetch(
        `https://api.github.com/installation/repositories?per_page=100&page=${page}`,
        {
          headers: {
            Authorization: `Bearer ${installationAccessToken}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
          },
        },
      );

      if (!reposResponse.ok) {
        throw new Error(
          `Failed to fetch repositories: ${reposResponse.statusText}`,
        );
      }

      const reposData = (await reposResponse.json()) as {
        total_count: number;
        repositories: GitHubRepository[];
      };

      allRepositories = [...allRepositories, ...reposData.repositories];

      // Check if there are more pages
      // GitHub returns up to 100 repos per page, so if we got less than 100, we're done
      hasMorePages = reposData.repositories.length === 100;
      page++;
    }

    // Delete existing repositories for this installation
    await prisma.gitHubInstallationRepository.deleteMany({
      where: {
        installationId: dbInstallation.id,
      },
    });

    // Store accessible repositories
    if (allRepositories.length > 0) {
      await prisma.gitHubInstallationRepository.createMany({
        data: allRepositories.map((repo) => ({
          installationId: dbInstallation.id,
          repositoryId: BigInt(repo.id),
          repositoryName: repo.name,
          repositoryFullName: repo.full_name,
          isPrivate: repo.private,
        })),
        // The installation webhook syncs the same repos concurrently
        skipDuplicates: true,
      });
    }

    log('GET /api/github-app/callback', SeverityNumber.INFO, {
      installation_id: installationId,
      setup_action: setupAction || 'unknown',
      repositories_count: allRepositories.length,
    });

    // Redirect to a success page that will close popup or redirect
    const redirectUrl = new URL(
      '/api/github-app/callback-success',
      `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`,
    );
    redirectUrl.searchParams.set('setup_action', setupAction || 'install');

    return NextResponse.redirect(redirectUrl.toString());
  } catch (error) {
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'GET /api/github-app/callback',
    });
    await posthog.shutdown();
    console.error('Error handling GitHub App callback:', error);
    return NextResponse.redirect(
      `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}?error=callback_failed`,
    );
  } finally {
    await flushLogs();
  }
}
