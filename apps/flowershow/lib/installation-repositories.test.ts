// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  listInstallationRepositories,
  syncInstallationRepositories,
} from './installation-repositories';

const LISTED = new Date('2026-12-26T12:00:00Z');
const row = (
  id: number,
  name = `r${id}`,
  isPrivate = false,
  createdAt = new Date('2026-12-01'),
) => ({
  id: `row-${id}`,
  repositoryId: BigInt(id),
  repositoryFullName: `x/${name}`,
  isPrivate,
  createdAt,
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
  complete = true,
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
    { repositories: current, startedAt: LISTED, complete },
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

  it.each([
    ['after', 1],
    ['just before', -30_000],
  ])(
    'keeps a repository the webhook added %s the listing began',
    async (_, ms) => {
      const added = new Date(LISTED.getTime() + ms);
      const t = await run([row(1), row(2, 'r2', false, added)], [repo(1)]);
      expect(t.deleteMany).not.toHaveBeenCalled();
    },
  );

  it('deletes nothing from an incomplete list, but still adds', async () => {
    const t = await run([row(1), row(2)], [repo(2), repo(3)], false);
    expect(t.deleteMany).not.toHaveBeenCalled();
    expect(t.createMany).toHaveBeenCalledTimes(1);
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

describe('listInstallationRepositories', () => {
  const pages = (...list: { ids: number[]; total: number }[]) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const page = list[Number(new URL(url).searchParams.get('page')) - 1]!;
        return Response.json({
          total_count: page.total,
          repositories: page.ids.map((id) => repo(id)),
        });
      }),
    );
  const ids = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('reads every page', async () => {
    pages({ ids: ids(1, 100), total: 101 }, { ids: [101], total: 101 });
    const list = await listInstallationRepositories('token');
    expect(list.repositories).toHaveLength(101);
    expect(list.complete).toBe(true);
  });

  it('notices a repository missed between two pages', async () => {
    // r1 is removed after page 1, so r101 moves to page 1 and is never seen.
    pages({ ids: ids(1, 100), total: 102 }, { ids: [102], total: 101 });
    const list = await listInstallationRepositories('token');
    expect(list.complete).toBe(false);
  });

  it('throws when GitHub fails, so nothing is changed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 })),
    );
    await expect(listInstallationRepositories('token')).rejects.toThrow();
  });
});
