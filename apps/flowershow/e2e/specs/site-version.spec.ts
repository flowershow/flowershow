import { expect, test } from '@playwright/test';
import { deleteRow } from '../../lib/delete-row';
import { getPrisma } from '../helpers/seed';

/**
 * Database triggers replace a site's version id on every change its public
 * pages depend on (migration 20261227120000_site_version). Cache keys include
 * the id, so a write that leaves it alone would leave old pages up.
 */
test.describe('site version', () => {
  const db = getPrisma();
  const ids: string[] = [];

  async function createSite(name: string) {
    const user = await db.user.create({
      data: { username: name, email: `${name}@example.com` },
    });
    ids.push(user.id);
    const site = await db.site.create({
      data: { subdomain: name, projectName: name, userId: user.id },
    });
    return { userId: user.id, siteId: site.id };
  }
  const versionOf = async (siteId: string) =>
    (await db.siteVersion.findUnique({ where: { siteId } }))?.version;

  /** A write to a site that is being deleted is refused; the worker retries. */
  const ignoreBeingDeleted = (error: unknown) => {
    if (!/site is being deleted/.test(String(error))) throw error;
  };

  test.afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
  });

  test('changes with every write that shows on the site, for that site only', async () => {
    const run = Date.now();
    const { siteId, userId } = await createSite(`version-a-${run}`);
    const other = await createSite(`version-b-${run}`);
    const file = (path: string) => ({
      siteId,
      path,
      size: 1,
      sha: 'x',
      extension: 'md',
    });
    const a = await db.blob.create({ data: file('a.md') });
    const b = await db.blob.create({ data: file('b.md') });

    const writes: Record<string, () => Promise<unknown>> = {
      'add a file': () => db.blob.create({ data: file('c.md') }),
      'add several files': () =>
        db.blob.createMany({ data: [file('d.md'), file('e.md')] }),
      'upsert a file': () =>
        db.blob.upsert({
          where: { siteId_path: { siteId, path: 'd.md' } },
          create: file('d.md'),
          update: { sha: 'z' },
        }),
      'change a file': () =>
        db.blob.update({ where: { id: a.id }, data: { sha: 'y' } }),
      'add a tag': () =>
        db.$executeRaw`INSERT INTO "Tag" (id, site_id, blob_id, tag, identity, source) SELECT ${`t${run}`}, ${siteId}, ${a.id}, 'T', 't', (enum_range(NULL::"TagSource"))[1]`,
      'change a tag': () =>
        db.tag.updateMany({ where: { siteId }, data: { tag: 'U' } }),
      'remove a tag': () => db.tag.deleteMany({ where: { siteId } }),
      'add a link': () =>
        db.link.create({
          data: {
            siteId,
            sourceBlobId: a.id,
            targetPath: 'b',
            linkType: 'wikilink',
          },
        }),
      'resolve a link': () =>
        db.link.updateMany({ where: { siteId }, data: { targetBlobId: b.id } }),
      'remove a link': () => db.link.deleteMany({ where: { siteId } }),
      'change settings': () =>
        db.site.update({
          where: { id: siteId },
          data: { configJson: { title: 'New' } },
        }),
      'rename the owner': () =>
        db.user.update({
          where: { id: userId },
          data: { username: `version-c-${run}` },
        }),
      'remove a file': () => db.blob.delete({ where: { id: b.id } }),
    };
    const otherBefore = await versionOf(other.siteId);
    for (const [name, write] of Object.entries(writes)) {
      const before = await versionOf(siteId);
      expect(before, name).toBeTruthy();
      await write();
      expect(await versionOf(siteId), name).not.toBe(before);
    }
    expect(await versionOf(other.siteId)).toBe(otherBefore);
  });

  test('goes with the site when the account is deleted', async () => {
    const { siteId, userId } = await createSite(`version-d-${Date.now()}`);
    await db.blob.create({
      data: { siteId, path: 'a.md', size: 1, sha: 'x', extension: 'md' },
    });
    await db.user.delete({ where: { id: userId } });
    expect(await versionOf(siteId)).toBeUndefined();
  });

  test('stays the same when a write is rolled back or changes nothing', async () => {
    const { siteId, userId } = await createSite(`version-e-${Date.now()}`);
    const before = await versionOf(siteId);
    await db
      .$transaction(async (tx) => {
        await tx.site.update({
          where: { id: siteId },
          data: { showSidebar: false },
        });
        throw new Error('roll back');
      })
      .catch(() => {});
    await db.blob.updateMany({ where: { siteId }, data: { sha: 'none' } });
    await db.user.update({ where: { id: userId }, data: { name: 'Name' } });
    expect(await versionOf(siteId)).toBe(before);
  });

  // Without the site lock in renew_site_versions the first pair deadlocks and
  // the second fails on the version row's foreign key.
  test('writers of one site wait for each other instead of failing', async () => {
    const run = Date.now();
    const { siteId, userId } = await createSite(`version-f-${run}`);
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    const file = (path: string) => ({
      siteId,
      path,
      size: 1,
      sha: 'x',
      extension: 'md',
    });

    // An update, because creating a file already locks the site.
    const { id } = await db.blob.create({ data: file('a.md') });
    await Promise.all([
      db.$transaction(async (tx) => {
        await tx.blob.update({ where: { id }, data: { sha: 'y' } });
        await wait(300);
        await tx.blob.create({ data: file('b.md') });
      }),
      wait(100).then(() =>
        db.site.update({
          where: { id: siteId },
          data: { projectName: `renamed-${run}` },
        }),
      ),
    ]);

    await Promise.all([
      db.$transaction(async (tx) => {
        await tx.site.delete({ where: { id: siteId } });
        await wait(300);
      }),
      wait(100).then(() =>
        db.user.update({
          where: { id: userId },
          data: { username: `version-g-${run}` },
        }),
      ),
    ]);
    expect(await versionOf(siteId)).toBeUndefined();
  });

  // The publish holds the file's row and needs the site's; the delete holds the
  // site's row and needs the file's.
  test('a site can be deleted while a publish writes one of its files', async () => {
    const { siteId } = await createSite(`version-h-${Date.now()}`);
    const { id } = await db.blob.create({
      data: { siteId, path: 'a.md', size: 1, sha: 'x', extension: 'md' },
    });
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    await Promise.all([
      db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Site" WHERE id = ${siteId} FOR UPDATE`;
        await wait(400);
        await tx.site.delete({ where: { id: siteId } });
      }),
      wait(100).then(() =>
        db.blob.update({ where: { id }, data: { sha: 'y' } }),
      ),
    ]);
    expect(await versionOf(siteId)).toBeUndefined();
  });

  test('deleting sites and accounts during heavy publishing never fails', async () => {
    for (let round = 0; round < 6; round++) {
      const { siteId, userId } = await createSite(
        `version-i${round}-${Date.now()}`,
      );
      await db.blob.createMany({
        data: ['a', 'b', 'c', 'd'].map((path) => ({
          siteId,
          path,
          size: 1,
          sha: '0',
          extension: 'md',
        })),
      });
      let stop = false;
      const publishers = [0, 1, 2, 3].map(async (n) => {
        for (let sha = 1; !stop; sha++) {
          const path = 'abcd'[(sha + n) % 4]!;
          await db.blob
            .updateMany({
              where: { siteId, path },
              data: { sha: `${n}-${sha}` },
            })
            .catch(ignoreBeingDeleted);
        }
      });
      await new Promise((done) => setTimeout(done, 50));
      await deleteRow(() =>
        round % 2
          ? db.user.delete({ where: { id: userId } })
          : db.site.delete({ where: { id: siteId } }),
      ).finally(() => {
        stop = true;
      });
      await Promise.all(publishers);
      expect(await versionOf(siteId)).toBeUndefined();
    }
  });

  // Such a write must fail. If it left the version alone instead, the new
  // content would be served under the old version once the delete is undone.
  test('a write during a delete that is rolled back never keeps the version', async () => {
    const { siteId } = await createSite(`version-k-${Date.now()}`);
    const file = { siteId, size: 1, sha: 'x', extension: 'md' };
    const a = await db.blob.create({ data: { ...file, path: 'a.md' } });
    const b = await db.blob.create({ data: { ...file, path: 'b.md' } });
    const before = await versionOf(siteId);
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    let refused = false;
    const [, deletion] = await Promise.all([
      // Holds up the delete at its first file until it gives up
      db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Blob" WHERE id = ${a.id} FOR UPDATE`;
        await wait(1500);
      }),
      wait(100)
        .then(() =>
          db.$transaction([
            db.$executeRaw`SET LOCAL lock_timeout = '800ms'`,
            db.site.delete({ where: { id: siteId } }),
          ]),
        )
        .then(
          () => 'deleted',
          () => 'rolled back',
        ),
      wait(400).then(() =>
        db.blob
          .update({ where: { id: b.id }, data: { sha: 'y' } })
          .catch((error) => {
            ignoreBeingDeleted(error);
            refused = true;
          }),
      ),
    ]);
    expect(deletion).toBe('rolled back');
    const { sha } = await db.blob.findUniqueOrThrow({ where: { id: b.id } });
    if (refused) expect(sha).toBe('x');
    else expect(await versionOf(siteId)).not.toBe(before);
  });

  // Skipping a version that another writer holds would break this: pages made
  // from the old content would then be served under the current version.
  test('one version never stands for two contents, also while the address changes', async () => {
    const run = Date.now();
    const { siteId } = await createSite(`version-j-${run}`);
    const file = { siteId, size: 1, sha: '0', extension: 'md' };
    const paths = ['a', 'b', 'c'];
    await db.blob.createMany({
      data: paths.map((path) => ({ ...file, path })),
    });
    const seen = new Map<string, string>();
    let mixed = 0;
    const end = Date.now() + 3000;
    const repeat = async (step: (n: number) => Promise<unknown>) => {
      for (let n = 0; Date.now() < end; n++) await step(n);
    };
    await Promise.all([
      ...[0, 1, 2].map((w) =>
        repeat((n) =>
          db.blob.updateMany({
            where: { siteId, path: paths[(n + w) % 3] },
            data: { sha: `${w}-${n}` },
          }),
        ),
      ),
      repeat((n) =>
        db.site.update({
          where: { id: siteId },
          data: { subdomain: `version-j-${run}-${n}` },
        }),
      ),
      ...[0, 1].map(() =>
        repeat(async () => {
          const [row] = await db.$queryRaw<
            { version: string; content: string }[]
          >`SELECT v.version, string_agg(b.sha, ',' ORDER BY b.path) AS content
            FROM "SiteVersion" v JOIN "Blob" b ON b.site_id = v.site_id
            WHERE v.site_id = ${siteId} GROUP BY v.version`;
          const before = seen.get(row!.version);
          if (before !== undefined && before !== row!.content) mixed++;
          seen.set(row!.version, row!.content);
        }),
      ),
    ]);
    expect(seen.size).toBeGreaterThan(20);
    expect(mixed).toBe(0);
  });
});
