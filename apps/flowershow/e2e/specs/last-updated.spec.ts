import { expect, test } from '../helpers/fixtures';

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
