import { env } from '@/env.mjs';
import {
  clearInstallationTokenCache,
  generateGitHubAppJWT,
  getInstallationTokenByGitHubId,
} from '@/lib/github';

/**
 * Everything that depends on the GitHub App's "Pull requests: read and write"
 * permission: reading a pull request and keeping one comment on it. To show the
 * link another way (e.g. as a commit status), replace this file and the
 * `pull_request` case in the webhook route.
 */

const API = 'https://api.github.com';

export type PullRequest = {
  open: boolean;
  headSha: string;
  baseBranch: string;
  /** From another repository, or one that no longer exists. */
  fromFork: boolean;
  author: string;
};

/** Where a pull request lives and which installation may act on it. */
export type PullRequestRef = {
  installationId: string;
  repository: string;
  number: number;
};

export class GitHubApiError extends Error {
  constructor(
    public status: number,
    path: string,
  ) {
    super(`GitHub API ${status}: ${path}`);
  }
}

async function api(
  installationId: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
  retried = false,
): Promise<any> {
  const token = await getInstallationTokenByGitHubId(installationId);
  const response = await fetch(`${API}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    // Next caches fetches by default in some contexts; state must be current.
    cache: 'no-store',
  });
  if (response.status === 403 && !retried) {
    // The cached token may be older than the owner's approval of the permission.
    clearInstallationTokenCache(installationId);
    return api(installationId, path, init, true);
  }
  if (!response.ok) throw new GitHubApiError(response.status, path);
  return response.json();
}

export async function getPullRequest(
  ref: PullRequestRef,
): Promise<PullRequest> {
  const pr = await api(
    ref.installationId,
    `/repos/${ref.repository}/pulls/${ref.number}`,
  );
  return {
    open: pr.state === 'open',
    headSha: pr.head.sha,
    baseBranch: pr.base.ref,
    fromFork: pr.head.repo?.id !== pr.base.repo.id,
    author: pr.user?.login ?? '',
  };
}

/** GitHub lists at most this many of a pull request's files. */
export const MAX_LISTED_FILES = 3000;

/**
 * Paths the pull request adds, changes, removes or renames (both names).
 */
export async function listChangedFiles(ref: PullRequestRef): Promise<string[]> {
  const paths: string[] = [];
  for (let page = 1; page <= 30; page++) {
    const files: Array<{ filename: string; previous_filename?: string }> =
      await api(
        ref.installationId,
        `/repos/${ref.repository}/pulls/${ref.number}/files?per_page=100&page=${page}`,
      );
    for (const f of files) {
      paths.push(f.filename);
      if (f.previous_filename) paths.push(f.previous_filename);
    }
    if (files.length < 100) break;
  }
  return paths;
}

/** Edit this site's comment on the pull request, or add it. */
export async function writeComment(
  ref: PullRequestRef,
  liveSiteId: string,
  body: string,
  opts: { onlyIfExists?: boolean } = {},
): Promise<void> {
  const marker = `<!-- flowershow-preview:${liveSiteId} -->`;
  const comments = `/repos/${ref.repository}/issues/${ref.number}/comments`;
  let existingId: number | undefined;
  for (let page = 1; page <= 30 && existingId === undefined; page++) {
    const list: Array<{
      id: number;
      body?: string;
      performed_via_github_app?: { id: number } | null;
    }> = await api(ref.installationId, `${comments}?per_page=100&page=${page}`);
    // Our own comments only: anyone can paste the marker into theirs.
    existingId = list.find(
      (c) =>
        String(c.performed_via_github_app?.id) === String(env.GITHUB_APP_ID) &&
        c.body?.includes(marker),
    )?.id;
    if (list.length < 100) break;
  }
  if (existingId === undefined && opts.onlyIfExists) return;
  await api(
    ref.installationId,
    existingId === undefined
      ? comments
      : `/repos/${ref.repository}/issues/comments/${existingId}`,
    {
      method: existingId === undefined ? 'POST' : 'PATCH',
      body: { body: `${marker}\n${body}` },
    },
  );
}

/**
 * May this GitHub user push to the repository, by any route (collaborator, team
 * or organization)? Looked up by the numeric id, as a login can be renamed and
 * then taken by someone else. Needs only the "Metadata" permission. Throws when
 * GitHub can't say.
 */
export async function canPush(
  installationId: string,
  repository: string,
  githubUserId: string,
): Promise<boolean> {
  try {
    const { login } = await api(installationId, `/user/${githubUserId}`);
    const { permission, user } = await api(
      installationId,
      `/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`,
    );
    return (
      String(user?.id) === githubUserId &&
      // "maintain" is reported as write, "triage" as read.
      (permission === 'admin' || permission === 'write')
    );
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) return false;
    throw error;
  }
}

/** Has the account approved the permission, and where can its owner do so? */
export async function getPreviewAccess(
  installationId: string,
): Promise<{ granted: boolean; approveUrl: string }> {
  const path = `/app/installations/${installationId}`;
  const response = await fetch(`${API}${path}`, {
    headers: {
      Authorization: `Bearer ${await generateGitHubAppJWT()}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    cache: 'no-store',
  });
  if (!response.ok) throw new GitHubApiError(response.status, path);
  const installation = await response.json();
  return {
    granted: installation.permissions?.pull_requests === 'write',
    approveUrl: installation.html_url,
  };
}
