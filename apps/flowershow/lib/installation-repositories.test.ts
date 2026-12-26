// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { syncInstallationRepositories } from './installation-repositories';

const row = (id: number, name = `r${id}`, isPrivate = false) => ({
  id: `row-${id}`,
  repositoryId: BigInt(id),
  repositoryFullName: `x/${name}`,
  isPrivate,
});
const repo = (id: number, name = `r${id}`, priv = false) => ({
  id,
  name,
  full_name: `x/${name}`,
  private: priv,
});

async function run(
  stored: ReturnType<typeof row>[],
  current: ReturnType<typeof repo>[],
) {
  const table = {
    findMany: vi.fn(async () => stored),
    deleteMany: vi.fn(),
    createMany: vi.fn(),
    updateMany: vi.fn(),
  };
  await syncInstallationRepositories(
    { gitHubInstallationRepository: table } as any,
    'inst',
    current,
  );
  return table;
}

describe('syncInstallationRepositories', () => {
  it('writes nothing when nothing changed, so sites keep their link', async () => {
    const t = await run([row(1), row(2)], [repo(1), repo(2)]);
    expect(t.deleteMany).not.toHaveBeenCalled();
    expect(t.createMany).not.toHaveBeenCalled();
    expect(t.updateMany).not.toHaveBeenCalled();
  });

  it('deletes only repositories that are gone and adds only new ones', async () => {
    const t = await run([row(1), row(2)], [repo(2), repo(3)]);
    expect(t.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['row-1'] } },
    });
    expect(t.createMany.mock.calls[0]![0]).toMatchObject({
      data: [{ installationId: 'inst', repositoryId: BigInt(3) }],
      skipDuplicates: true,
    });
  });

  it('updates a renamed or newly private repository in place', async () => {
    const t = await run([row(1)], [repo(1, 'new', true)]);
    expect(t.updateMany).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: {
        repositoryName: 'new',
        repositoryFullName: 'x/new',
        isPrivate: true,
      },
    });
    expect(t.deleteMany).not.toHaveBeenCalled();
  });
});
