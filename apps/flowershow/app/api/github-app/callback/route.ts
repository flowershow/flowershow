import {
  type GitHubAppCallbackError,
  GitHubAppCallbackQuerySchema,
} from '@flowershow/api-contract';
import jwt from 'jsonwebtoken';
import { type NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { env } from '@/env.mjs';
import { getInstallationTokenByGitHubId } from '@/lib/github';
import {
  installStateCookieAttributes,
  installStateCookieName,
  verifyInstallState,
} from '@/lib/github-install-state';
import { flushLogs, log, SeverityNumber } from '@/lib/otel-logger';
import PostHogClient from '@/lib/server-posthog';
import { authOptions } from '@/server/auth';
import prisma from '@/server/db';

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const protocol = isSecure ? 'https' : 'http';
const cloudOrigin = `${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;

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
export async function GET(request: NextRequest) {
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
        cloudOrigin,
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
        `${cloudOrigin}?error=missing_installation_id`,
      );
    }

    const { setup_action: setupAction, code } = parsedQuery.data;
    const installationId: string = parsedQuery.data.installation_id;

    // The state is single-use: whatever happens next, clear the nonce cookie.
    const response = await linkInstallation({
      installationId,
      state: parsedQuery.data.state,
      cookieNonce: request.cookies.get(installStateCookieName())?.value,
      code,
      setupAction,
    });
    response.cookies.set(
      installStateCookieName(),
      '',
      installStateCookieAttributes(0),
    );
    return response;
  } catch (error) {
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'GET /api/github-app/callback',
    });
    await posthog.shutdown();
    console.error('Error handling GitHub App callback:', error);
    const response = NextResponse.redirect(
      `${cloudOrigin}?error=callback_failed`,
    );
    response.cookies.set(
      installStateCookieName(),
      '',
      installStateCookieAttributes(0),
    );
    return response;
  } finally {
    await flushLogs();
  }
}

async function linkInstallation({
  installationId,
  state,
  cookieNonce,
  code,
  setupAction,
}: {
  installationId: string;
  state: string;
  cookieNonce: string | undefined;
  code: string | undefined;
  setupAction: string | undefined;
}): Promise<NextResponse> {
  // 1. The state must be ours, unexpired, and started in this browser
  //    (nonce cookie). This stops an attacker sending a victim through the
  //    flow with the attacker's state, so that the victim's GitHub `code`
  //    would vouch for an installation linked to the attacker.
  const verifiedState = await verifyInstallState(state, cookieNonce);
  if (!verifiedState.ok) {
    log('GET /api/github-app/callback', SeverityNumber.WARN, {
      installation_id: installationId,
      reason: verifiedState.reason,
    });
    // Expired, forged, already used, or started in another browser or tab.
    return callbackErrorRedirect('state_expired');
  }
  const { userId } = verifiedState;

  // 2. ...and belong to the user signed in in this browser.
  const session = await getServerSession(authOptions);
  if (session?.user?.id !== userId) {
    log('GET /api/github-app/callback', SeverityNumber.WARN, {
      installation_id: installationId,
      reason: session?.user?.id ? 'session_mismatch' : 'no_session',
    });
    return callbackErrorRedirect('session_mismatch');
  }

  // 3. Fetch the installation as the app. The installation_id in the query
  //    string is attacker-controlled and the app JWT can read *any*
  //    installation of our app, so nothing here proves the user's access.
  const installation = await fetchInstallation(installationId);
  let repositoriesPromise: Promise<GitHubRepository[]> | undefined;
  const loadRepositories = () => {
    repositoriesPromise ??= getInstallationTokenByGitHubId(
      String(installation.id),
    ).then(fetchInstallationRepositories);
    return repositoriesPromise;
  };

  // 4. Prove this Flowershow user may link it. The same installation can be
  //    linked to multiple Flowershow users.
  const where = {
    installationId_userId: {
      installationId: BigInt(installation.id),
      userId,
    },
  };
  const existing = await prisma.gitHubInstallation.findUnique({
    where,
    select: { id: true },
  });
  const verifiedBy = await verifyInstallationAccess({
    installation,
    loadRepositories,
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
  const repositories = await loadRepositories();

  // 5. Link. Upsert (not find-then-create): the `installation.created`
  //    webhook races this callback on fresh installs and upserts the same
  //    (installationId, userId) row.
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
      userId,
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
        verifiedBy,
      },
    });
    await posthog.shutdown();
  }

  // Replace the stored repositories for this link
  await prisma.gitHubInstallationRepository.deleteMany({
    where: { installationId: dbInstallation.id },
  });
  if (repositories.length > 0) {
    await prisma.gitHubInstallationRepository.createMany({
      data: repositories.map((repo) => ({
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
    repositories_count: repositories.length,
    verified_by: verifiedBy,
  });

  // Redirect to a success page that will close popup or redirect
  const redirectUrl = new URL('/api/github-app/callback-success', cloudOrigin);
  redirectUrl.searchParams.set('setup_action', setupAction || 'install');
  return NextResponse.redirect(redirectUrl.toString());
}

function callbackErrorRedirect(error: GitHubAppCallbackError) {
  const url = new URL('/api/github-app/callback-success', cloudOrigin);
  url.searchParams.set('error', error);
  return NextResponse.redirect(url.toString());
}

function appJWT(): string {
  const now = Math.floor(Date.now() / 1000);
  const privateKey = Buffer.from(env.GITHUB_APP_PRIVATE_KEY, 'base64').toString(
    'utf8',
  );
  return jwt.sign(
    { iat: now, exp: now + 600, iss: env.GITHUB_APP_ID },
    privateKey,
    { algorithm: 'RS256' },
  );
}

async function fetchInstallation(
  installationId: string,
): Promise<GitHubInstallation> {
  const res = await fetch(
    `https://api.github.com/app/installations/${installationId}`,
    { headers: { ...githubHeaders, Authorization: `Bearer ${appJWT()}` } },
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch installation: ${res.statusText}`);
  }
  return (await res.json()) as GitHubInstallation;
}

/** GitHub caps per_page at 100; stop after this many pages. */
const MAX_PAGES = 50;

/** Every repository in the installation (installation token). */
async function fetchInstallationRepositories(
  installationToken: string,
): Promise<GitHubRepository[]> {
  const repos: GitHubRepository[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(
      `https://api.github.com/installation/repositories?per_page=100&page=${page}`,
      {
        headers: {
          ...githubHeaders,
          Authorization: `Bearer ${installationToken}`,
        },
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to fetch repositories: ${res.statusText}`);
    }
    const body = (await res.json()) as { repositories: GitHubRepository[] };
    repos.push(...body.repositories);
    if (body.repositories.length < 100) return repos;
  }
  throw new Error(`Installation has more than ${MAX_PAGES * 100} repositories`);
}

type VerifiedBy = 'personal_account' | 'existing_link' | 'user_token';

/**
 * Prove that Flowershow user `userId` may link `installation` (and so see all
 * of `repositories`). Returns how it was proved, or null if it could not be.
 *
 * 1. A personal-account install whose account id is the user's own linked
 *    GitHub account (NextAuth Account.providerAccountId is the numeric GitHub
 *    id).
 * 2. The user is already linked to this installation (by an earlier verified
 *    callback or by the signed `installation.created` webhook, which maps the
 *    GitHub sender id to the user). Re-running the callback then only refreshes
 *    the repo list, which `github.syncInstallation` can do anyway.
 * 3. `code` (sent by GitHub when the app has "Request user authorization
 *    (OAuth) during installation" on): exchange it for a user-to-server token.
 *    GitHub must list the installation under GET /user/installations, and the
 *    user must be able to read *every private* repository in it. GitHub lists
 *    an installation if the user can reach any one of its repos, and the link
 *    grants all of them, so membership alone is not enough. Public repos are
 *    readable by anyone (and GitHub omits them from the user's list unless the
 *    user has explicit permission), so they are not checked.
 */
async function verifyInstallationAccess({
  installation,
  loadRepositories,
  userId,
  code,
  alreadyLinked,
}: {
  installation: GitHubInstallation;
  loadRepositories: () => Promise<GitHubRepository[]>;
  userId: string;
  code: string | undefined;
  alreadyLinked: boolean;
}): Promise<VerifiedBy | null> {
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

  if (code) {
    const userToken = await exchangeCodeForUserToken(code);
    if (!userToken) return null;
    if (!(await userCanAccessInstallation(userToken, installation.id))) {
      return null;
    }
    const readable = await listUserRepositoryIds(userToken, installation.id);
    const repositories = await loadRepositories();
    if (
      readable &&
      repositories.filter((r) => r.private).every((r) => readable.has(r.id))
    ) {
      return 'user_token';
    }
  }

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

/** True if GET /user/installations (paginated) lists `installationId`. */
async function userCanAccessInstallation(
  userToken: string,
  installationId: number,
): Promise<boolean> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(
      `https://api.github.com/user/installations?per_page=100&page=${page}`,
      { headers: { ...githubHeaders, Authorization: `Bearer ${userToken}` } },
    );
    if (!res.ok) return false;
    const body = (await res.json()) as {
      installations?: Array<{ id: number }>;
    };
    const installations = body.installations ?? [];
    if (installations.some((i) => i.id === installationId)) return true;
    if (installations.length < 100) return false;
  }
  return false;
}

/**
 * Ids of the repositories in `installationId` that the token's user can read
 * (GET /user/installations/:id/repositories, paginated). Null if refused.
 */
async function listUserRepositoryIds(
  userToken: string,
  installationId: number,
): Promise<Set<number> | null> {
  const ids = new Set<number>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(
      `https://api.github.com/user/installations/${installationId}/repositories?per_page=100&page=${page}`,
      { headers: { ...githubHeaders, Authorization: `Bearer ${userToken}` } },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      repositories?: Array<{ id: number }>;
    };
    const repos = body.repositories ?? [];
    for (const r of repos) ids.add(r.id);
    if (repos.length < 100) return ids;
  }
  // Too many pages to be sure we saw them all: don't claim full access.
  return null;
}
