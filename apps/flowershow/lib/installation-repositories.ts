import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

type Repo = { id: number; name: string; full_name: string; private: boolean };

/**
 * Make the stored repositories of an installation match GitHub's list.
 *
 * Rows of repositories that are still there keep their id. Sites point at
 * these rows with ON DELETE SET NULL and are found through them on a push, so
 * deleting and recreating a row would silently stop its sites from syncing.
 */
export async function syncInstallationRepositories(
  db: Db,
  installationDbId: string,
  repositories: Repo[],
): Promise<void> {
  const stored = await db.gitHubInstallationRepository.findMany({
    where: { installationId: installationDbId },
    select: {
      id: true,
      repositoryId: true,
      repositoryFullName: true,
      isPrivate: true,
    },
  });
  const byRepoId = new Map(
    stored.map((row) => [String(row.repositoryId), row]),
  );
  const current = new Set(repositories.map((repo) => String(repo.id)));

  const gone = stored.filter((row) => !current.has(String(row.repositoryId)));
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
