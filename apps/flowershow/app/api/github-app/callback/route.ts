import { GitHubAppCallbackQuerySchema } from '@flowershow/api-contract';
import { jwtVerify } from 'jose';
import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { env } from '@/env.mjs';
import { getInstallationToken } from '@/lib/github';
import { flushLogs, log, SeverityNumber } from '@/lib/otel-logger';
import PostHogClient from '@/lib/server-posthog';
import { authOptions } from '@/server/auth';
import prisma from '@/server/db';

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const protocol = isSecure ? 'https' : 'http';

const githubHeaders = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};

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
      code: searchParams.get('code') ?? undefined,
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

    const { setup_action: setupAction, code } = parsedQuery.data;
    const installationId: string = parsedQuery.data.installation_id;
    const state: string = parsedQuery.data.state;

    // Verify the JWT token from state parameter to get user ID
    let userId: string;
    try {
      const secret = new TextEncoder().encode(env.NEXTAUTH_SECRET);
      const { payload } = await jwtVerify(state, secret, {
        algorithms: ['HS256'],
        requiredClaims: ['exp'],
      });
      userId = payload.userId as string;

      if (!userId || typeof userId !== 'string') {
        throw new Error('Invalid token payload');
      }
    } catch (error) {
      console.error('Failed to verify state token:', error);
      return NextResponse.redirect(
        `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}?error=invalid_state`,
      );
    }

    // Bind the state to the browser's Flowershow session. Without this, an
    // attacker could send a victim through GitHub's OAuth flow carrying the
    // attacker's state, and the victim's `code` would vouch for an
    // installation that then gets linked to the attacker's account.
    const session = await getServerSession(authOptions);
    if (session?.user?.id !== userId) {
      log('GET /api/github-app/callback', SeverityNumber.WARN, {
        installation_id: installationId,
        reason: session?.user?.id ? 'session_mismatch' : 'no_session',
      });
      return callbackErrorRedirect('session_mismatch');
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
        headers: { ...githubHeaders, Authorization: `Bearer ${appJWT}` },
      },
    );

    if (!installationResponse.ok) {
      throw new Error(
        `Failed to fetch installation: ${installationResponse.statusText}`,
      );
    }

    const installation =
      (await installationResponse.json()) as GitHubInstallation;

    // The installation_id in the query string is attacker-controlled, and the
    // app JWT above can read *any* installation of our app. So before linking
    // we must prove this Flowershow user can access the installation.
    // The same installation can be linked to multiple Flowershow users.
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

    const verifiedBy = await verifyInstallationAccess({
      installation,
      userId,
      code,
      alreadyLinked: Boolean(existing),
    });
    if (!verifiedBy) {
      log('GET /api/github-app/callback', SeverityNumber.WARN, {
        installation_id: installationId,
        account_type: installation.account.type,
        has_code: Boolean(code),
        reason: 'unverified_installation',
      });
      return callbackErrorRedirect('unverified_installation');
    }

    // Upsert (not find-then-create): the `installation.created` webhook races
    // this callback on fresh installs and upserts the same (installationId, userId) row.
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
            ...githubHeaders,
            Authorization: `Bearer ${installationAccessToken}`,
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
      verified_by: verifiedBy,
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

type CallbackError = 'unverified_installation' | 'session_mismatch';

function callbackErrorRedirect(error: CallbackError) {
  const url = new URL(
    '/api/github-app/callback-success',
    `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`,
  );
  url.searchParams.set('error', error);
  return NextResponse.redirect(url.toString());
}

type VerifiedBy = 'user_token' | 'personal_account' | 'existing_link';

/**
 * Prove that Flowershow user `userId` may link `installation`. Returns how it
 * was proved, or null if it could not be.
 *
 * 1. `code` (sent by GitHub when the app has "Request user authorization
 *    (OAuth) during installation" on): exchange it for a user-to-server token
 *    and check GitHub lists the installation under GET /user/installations.
 * 2. A personal-account install whose account id is the user's own linked
 *    GitHub account (NextAuth Account.providerAccountId is the numeric GitHub id).
 * 3. The user is already linked to this installation (by an earlier verified
 *    callback or by the signed `installation.created` webhook, which maps the
 *    GitHub sender id to the user). Re-running the callback then only refreshes
 *    the repo list, which `github.syncInstallation` can do anyway.
 */
async function verifyInstallationAccess({
  installation,
  userId,
  code,
  alreadyLinked,
}: {
  installation: GitHubInstallation;
  userId: string;
  code: string | undefined;
  alreadyLinked: boolean;
}): Promise<VerifiedBy | null> {
  if (code) {
    const userToken = await exchangeCodeForUserToken(code);
    if (userToken) {
      const ids = await listUserInstallationIds(userToken);
      if (ids?.has(installation.id)) return 'user_token';
    }
  }

  if (installation.account.type === 'User') {
    const accounts = await prisma.account.findMany({
      where: { userId, provider: 'github' },
      select: { providerAccountId: true },
    });
    if (
      accounts.some(
        (a) => a.providerAccountId === String(installation.account.id),
      )
    ) {
      return 'personal_account';
    }
  }

  if (alreadyLinked) return 'existing_link';

  return null;
}

/** Exchange a GitHub App OAuth `code` for a user-to-server token. Not stored. */
async function exchangeCodeForUserToken(code: string): Promise<string | null> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: env.GITHUB_APP_CLIENT_ID,
      client_secret: env.GITHUB_APP_CLIENT_SECRET,
      code,
    }),
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { access_token?: unknown };
  return typeof body.access_token === 'string' && body.access_token
    ? body.access_token
    : null;
}

/**
 * Installation ids of this app that the token's user can access
 * (GET /user/installations, paginated). Null if GitHub refuses.
 */
async function listUserInstallationIds(
  userToken: string,
): Promise<Set<number> | null> {
  const ids = new Set<number>();
  const maxPages = 50;
  for (let page = 1; page <= maxPages; page++) {
    const res = await fetch(
      `https://api.github.com/user/installations?per_page=100&page=${page}`,
      { headers: { ...githubHeaders, Authorization: `Bearer ${userToken}` } },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      installations?: Array<{ id: number }>;
    };
    const installations = body.installations ?? [];
    for (const i of installations) ids.add(i.id);
    if (installations.length < 100) break;
  }
  return ids;
}
