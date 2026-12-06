import {
  GITHUB_SYNC_CONFLICT,
  GITHUB_SYNC_OVERWRITE_HEADER,
  type GitHubSyncConflictError,
} from '@flowershow/api-contract';
import { NextResponse } from 'next/server';

/**
 * A site connected to a GitHub repository is overwritten by every GitHub sync
 * (a full mirror of the repo), so a direct publish to it (Obsidian plugin,
 * CLI, chat/MCP) is silently undone. Direct-publish routes refuse it unless
 * the client sends GITHUB_SYNC_OVERWRITE_HEADER: true after the user confirms.
 * GitHub sync itself runs in the Cloudflare worker and never calls these
 * routes, so it is not affected.
 */

/** Prisma `select` for the fields githubSyncConflict needs. */
export const githubSyncSelect = {
  ghRepository: true,
  installationRepositoryId: true,
  installationRepository: { select: { repositoryFullName: true } },
} as const;

export type GithubSyncFields = {
  ghRepository: string | null;
  installationRepositoryId: string | null;
  installationRepository: { repositoryFullName: string } | null;
};

const DOCS_URL =
  'https://flowershow.app/docs/guides/publish-obsidian-vault#if-your-site-already-syncs-from-github';

/**
 * Shown as is by every client, including old Obsidian plugins and CLIs that
 * can't opt in, so it says what to do without client-specific steps.
 */
export function githubSyncConflictMessage(repository: string): string {
  return `This site syncs from GitHub (${repository}), and the next sync would overwrite what you publish. Publish through GitHub, disconnect GitHub in the site settings, or confirm to publish anyway (update the Flowershow Obsidian plugin or CLI to get that option). More: ${DOCS_URL}`;
}

/** The GitHub repository a site syncs from, or null if it isn't connected. */
export function githubSyncRepository(site: GithubSyncFields): string | null {
  if (!site.ghRepository && !site.installationRepositoryId) return null;
  return (
    site.installationRepository?.repositoryFullName ??
    site.ghRepository ??
    'a GitHub repository'
  );
}

/**
 * The 409 to return for a direct publish to a site that syncs from GitHub,
 * or null when the site isn't connected or the client opted in. Call it only
 * after the caller is authorized for the site: the message names the repo.
 */
export function githubSyncConflict(
  request: Request,
  site: GithubSyncFields,
): NextResponse | null {
  const repository = githubSyncRepository(site);
  if (!repository) return null;
  const optIn = request.headers.get(GITHUB_SYNC_OVERWRITE_HEADER);
  if (optIn?.trim().toLowerCase() === 'true') return null;
  const message = githubSyncConflictMessage(repository);
  return NextResponse.json(
    {
      error: GITHUB_SYNC_CONFLICT,
      error_description: message,
      message,
      repository,
    } satisfies GitHubSyncConflictError,
    { status: 409 },
  );
}
