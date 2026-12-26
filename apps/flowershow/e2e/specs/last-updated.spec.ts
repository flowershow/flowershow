import { PrismaClient } from '@prisma/client';
import { expect, test } from '../helpers/fixtures';
import { FREE_SITE } from '../helpers/seed';

// The database trigger behind the computed date, on the real migration
test('content_updated_at is set only when the content hash changes', async () => {
  const db = new PrismaClient();
  const where = {
    siteId_path: { siteId: FREE_SITE.id, path: 'trigger-check.bin' },
  };
  const write = (sha: string) =>
    db.blob.upsert({
      where,
      create: { ...where.siteId_path, sha, size: 1 },
      update: { sha },
    });
  try {
    expect((await write('a')).contentUpdatedAt).toBeNull();
    expect((await write('a')).contentUpdatedAt).toBeNull();
    expect((await write('b')).contentUpdatedAt).toBeInstanceOf(Date);
  } finally {
    await db.blob.delete({ where }).catch(() => {});
    await db.$disconnect();
  }
});

test('the header shows the frontmatter updated date', async ({
  page,
  basePath,
}) => {
  await page.goto(`${basePath}/last-updated`);
  const updated = page.locator('.page-header-updated');
  await expect(updated).toHaveText('Updated November 30, 2026');
  await expect(updated.locator('time')).toHaveAttribute(
    'datetime',
    '2026-11-30',
  );
});

test('the date is off unless turned on', async ({ page, basePath }) => {
  await page.goto(`${basePath}/frontmatter`);
  await expect(page.locator('.page-header')).toBeVisible();
  await expect(page.locator('.page-header-updated')).toHaveCount(0);
});
