import { TRPCError } from '@trpc/server';
import {
  type GitHubAPIRepository,
  getInstallationToken,
  githubJsonFetch,
} from '@/lib/github';
import { githubAppInstallUrl } from '@/lib/github-install-url';
import prisma from '@/server/db';

/**
 * Finding and checking the GitHub repository a site is created from. Access
 * always goes through a GitHub App installation linked to the user, for both
 * the check and the token.
 */

export type RepoAccess =
  | {
      ok: true;
      /** GitHubInstallationRepository row id. */
      rowId: string;
      repositoryId: bigint;
      fullName: string;
      installationDbId: string;
      githubInstallationId: string;
    }
  | {
      ok: false;
      code: 'github_app_not_installed' | 'github_repo_not_granted';
      message: string;
      installUrl: string;
    };

/** `owner/repo`, or null. GitHub allows letters, digits, `-`, `_` and `.`. */
export function parseRepository(input: string): string | null {
  const match = /^([a-z0-9][a-z0-9-]*)\/([a-z0-9._-]+)$/i.exec(input.trim());
  return match && !/^\.{1,2}$/.test(match[2]!) ? match[0] : null;
}

/**
 * The folder without `./` or extra slashes, null for the whole repository, or
 * undefined if it is not a usable path. Matches the sync worker, which treats
 * `/docs/` and `docs` as the same folder.
 */
export function normalizeRootDir(input: string): string | null | undefined {
  const parts = input
    .trim()
    .split('/')
    .filter((part) => part !== '' && part !== '.');

  if (parts.includes('..') || /[\\\u0000-\u001f]/.test(input)) return undefined;
  // The sync worker drops a one-letter first folder and would publish `docs`
  // for `a/docs`. Refuse until that is fixed there.
  if (parts.length > 1 && parts[0]!.length === 1) return undefined;
  return parts.join('/') || null;
}

/** The user's access to `repository` (`owner/repo`, any case). */
export async function findRepoAccess(
  userId: string,
  repository: string,
): Promise<RepoAccess> {
  const wanted = repository.toLowerCase();
  const rows = await prisma.gitHubInstallationRepository.findMany({
    where: {
      installation: { userId, suspendedAt: null },
      repositoryFullName: { equals: repository, mode: 'insensitive' },
    },
    select: {
      id: true,
      repositoryId: true,
      repositoryFullName: true,
      installation: { select: { id: true, installationId: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  // Prisma's insensitive match is ILIKE, where `_` matches any character, so
  // `my_repo` also finds `my-repo`. Compare again.
  const row = rows.find((r) => r.repositoryFullName.toLowerCase() === wanted);
  if (row) {
    return {
      ok: true,
      rowId: row.id,
      repositoryId: row.repositoryId,
      fullName: row.repositoryFullName,
      installationDbId: row.installation.id,
      githubInstallationId: row.installation.installationId.toString(),
    };
  }

  const owner = wanted.split('/')[0]!;
  const installations = await prisma.gitHubInstallation.findMany({
    where: { userId },
    select: { accountLogin: true, accountId: true, suspendedAt: true },
  });
  const onOwner = installations.filter(
    (i) => i.accountLogin.toLowerCase() === owner,
  );
  const next = 'then run this again';
  if (onOwner.length === 0) {
    return {
      ok: false,
      code: 'github_app_not_installed',
      message: `The Flowershow GitHub App isn't connected to your account for ${repository}. Open the link, install it and give it access to the repository, ${next}.`,
      installUrl: githubAppInstallUrl(),
    };
  }
  return {
    ok: false,
    code: 'github_repo_not_granted',
    message: onOwner.every((i) => i.suspendedAt)
      ? `The Flowershow GitHub App is suspended for ${owner}. Unsuspend it on GitHub, ${next}.`
      : `The Flowershow GitHub App is installed for ${owner} but can't read ${repository}, or the repository doesn't exist. Open the link and give the app access to it, ${next}.`,
    installUrl: githubAppInstallUrl(onOwner[0]!.accountId.toString()),
  };
}

export type SourceCheck =
  | { ok: true; branch: string; isPrivate: boolean }
  | {
      ok: false;
      code:
        | 'github_repo_not_granted'
        | 'branch_not_found'
        | 'root_dir_not_found'
        | 'github_unavailable';
      message: string;
    };

/** Check the branch (default: the repository's own) and folder on GitHub. */
export async function checkRepoSource(
  access: Pick<
    Extract<RepoAccess, { ok: true }>,
    'fullName' | 'installationDbId'
  >,
  branch: string | undefined,
  rootDir: string | null,
): Promise<SourceCheck> {
  const repo = `/repos/${access.fullName}`;
  try {
    const accessToken = await getInstallationToken(access.installationDbId);
    const get = <T>(url: string) =>
      githubJsonFetch<T>({
        url,
        accessToken,
        cacheOptions: { cache: 'no-store' },
      });

    const info = await orNull(get<GitHubAPIRepository>(repo));
    if (!info) {
      // Our record of the grant is out of date.
      return {
        ok: false,
        code: 'github_repo_not_granted',
        message: `The Flowershow GitHub App can no longer read ${access.fullName}. It may have been deleted, or access was removed. Open the link and give the app access to it, then run this again.`,
      };
    }
    const wanted = branch ?? info.default_branch;
    const found = await orNull(
      get<{ name: string }>(`${repo}/branches/${encodeURIComponent(wanted)}`),
    );
    if (!found) {
      return {
        ok: false,
        code: 'branch_not_found',
        message: `${access.fullName} has no branch "${wanted}".`,
      };
    }
    if (rootDir) {
      const path = rootDir.split('/').map(encodeURIComponent).join('/');
      // A folder is an array of entries; a file is an object.
      const entries = await orNull(
        get<unknown>(
          `${repo}/contents/${path}?ref=${encodeURIComponent(found.name)}`,
        ),
      );
      if (!Array.isArray(entries)) {
        return {
          ok: false,
          code: 'root_dir_not_found',
          message: `${access.fullName} has no folder "${rootDir}" on branch "${found.name}".`,
        };
      }
    }
    // GitHub follows a renamed branch, so keep the name it answers with.
    return { ok: true, branch: found.name, isPrivate: info.private };
  } catch (error) {
    console.error('Could not check a GitHub repository:', error);
    return {
      ok: false,
      code: 'github_unavailable',
      message: `Could not read ${access.fullName} from GitHub just now. Nothing was created. Try again in a minute.`,
    };
  }
}

/** The response, or null when GitHub says 404. */
async function orNull<T>(response: Promise<T>): Promise<T | null> {
  try {
    return await response;
  } catch (error) {
    if (error instanceof TRPCError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
}
