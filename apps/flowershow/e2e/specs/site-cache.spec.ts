import { expect, test } from '../helpers/fixtures';
import { FREE_SITE, getPrisma } from '../helpers/seed';

/**
 * Pages come from the cache until the database gives the site a new version id
 * (lib/site-cache.ts). These writes go straight to the database, so nothing
 * purges the cache by tag, as a publish would.
 */
test('a page comes from the cache until its site changes, then is new at once', async ({
  page,
  basePath,
}) => {
  const db = getPrisma();
  const where = {
    siteId_path: { siteId: FREE_SITE.id, path: 'last-updated.md' },
  };
  const { metadata } = await db.blob.findUniqueOrThrow({ where });
  const original = metadata as Record<string, string>;
  const withDescription = (description: string) => ({
    where,
    data: { metadata: { ...original, description } },
  });
  const expectDescription = async (text: string) => {
    await page.goto(`${basePath}/last-updated`);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      text,
    );
  };

  try {
    await expectDescription(original.description!);

    // With triggers off the version stays, so the stored copy must be used.
    await db.$transaction([
      db.$executeRaw`SET LOCAL session_replication_role = 'replica'`,
      db.blob.update(withDescription('Changed without a new version')),
    ]);
    await expectDescription(original.description!);

    await db.blob.update(withDescription('Changed with a new version'));
    await expectDescription('Changed with a new version');
  } finally {
    await db.blob.update({ where, data: { metadata: original } });
  }
});
