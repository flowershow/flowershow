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
});
