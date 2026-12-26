import { expect, test } from '@playwright/test';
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
});
