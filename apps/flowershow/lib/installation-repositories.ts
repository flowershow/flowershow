import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

type Repo = { id: number; name: string; full_name: string; private: boolean };

export type RepositoryList = {
  repositories: Repo[];
  startedAt: Date;
  /** False when GitHub's list changed while we read its pages. */
  complete: boolean;
};

const MAX_PAGES = 50;
/** Rows this new may be missing from GitHub's list, or from another clock. */
const NEW_ROW_MS = 60 * 1000;

/** Every repository the installation can read, from GitHub. */
export async function listInstallationRepositories(
  installationToken: string,
): Promise<RepositoryList> {
  const startedAt = new Date();
  const byId = new Map<number, Repo>();
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(
      `https://api.github.com/installation/repositories?per_page=100&page=${page}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          Authorization: `Bearer ${installationToken}`,
        },
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to fetch repositories: ${res.statusText}`);
    }
    const body = (await res.json()) as {
      total_count: number;
      repositories: Repo[];
    };
    for (const repo of body.repositories) byId.set(repo.id, repo);
    // The highest count seen: a repository removed between two pages moves the
    // next one onto a page we have already read.
    total = Math.max(total, body.total_count);
    if (body.repositories.length < 100) {
      return {
        repositories: [...byId.values()],
        startedAt,
        complete: byId.size >= total,
      };
    }
  }
  throw new Error(`Installation has more than ${MAX_PAGES * 100} repositories`);
}

/**
 * Make the stored repositories of an installation match GitHub's list.
 *
 * Rows of repositories that are still there keep their id. Sites point at
 * these rows with ON DELETE SET NULL and are found through them on a push, so
 * deleting and recreating a row would silently stop its sites from syncing.
 * For the same reason a row is deleted only if the list is complete and the row
 * is older than it: the webhook may have just added one. A repository that
 * is really gone is deleted by its webhook or the next refresh.
 */
export async function syncInstallationRepositories(
  db: Db,
  installationDbId: string,
  { repositories, startedAt, complete }: RepositoryList,
): Promise<void> {
  const stored = await db.gitHubInstallationRepository.findMany({
    where: { installationId: installationDbId },
    select: {
      id: true,
      repositoryId: true,
      repositoryFullName: true,
      isPrivate: true,
      createdAt: true,
    },
  });
  const byRepoId = new Map(
    stored.map((row) => [String(row.repositoryId), row]),
  );
  const current = new Set(repositories.map((repo) => String(repo.id)));

  const gone = stored.filter(
    (row) =>
      complete &&
      row.createdAt.getTime() < startedAt.getTime() - NEW_ROW_MS &&
      !current.has(String(row.repositoryId)),
  );
  if (gone.length > 0) {
    await db.gitHubInstallationRepository.deleteMany({
      where: { id: { in: gone.map((row) => row.id) } },
    });
  }

  const added = repositories.filter((repo) => !byRepoId.has(String(repo.id)));
  if (added.length > 0) {
    await db.gitHubInstallationRepository.createMany({
      data: added.map((repo) => ({
        installationId: installationDbId,
        repositoryId: BigInt(repo.id),
        repositoryName: repo.name,
        repositoryFullName: repo.full_name,
        isPrivate: repo.private,
      })),
      // The installation webhook stores the same repositories concurrently.
      skipDuplicates: true,
    });
  }

  for (const repo of repositories) {
    const row = byRepoId.get(String(repo.id));
    if (
      !row ||
      (row.repositoryFullName === repo.full_name &&
        row.isPrivate === repo.private)
    ) {
      continue;
    }
    await db.gitHubInstallationRepository.updateMany({
      where: { id: row.id },
      data: {
        repositoryName: repo.name,
        repositoryFullName: repo.full_name,
        isPrivate: repo.private,
      },
    });
  }
}
