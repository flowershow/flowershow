import { expect, type Page, test } from '../helpers/fixtures';

/** The test site has its own 404.md. */
async function expectCustomNotFound(page: Page) {
  const notFound = page.locator('.not-found-page');
  await expect(notFound).toBeVisible();
  await expect(notFound.locator('.page-header-title')).toHaveText(
    'Nothing grows here',
  );
  await expect(notFound).toContainText("the site's own not-found page");
}

for (const path of [
  '/this-page-does-not-exist',
  '/a/b/c/d/nope',
  // the 404 page's own address is a 404 too
  '/404',
]) {
  test(`${path} returns 404 with the site's 404.md`, async ({
    page,
    basePath,
  }) => {
    const response = await page.goto(`${basePath}${path}`);
    expect(response?.status()).toBe(404);
    await expectCustomNotFound(page);
  });
}

test('an existing page is not affected', async ({ page, basePath }) => {
  const response = await page.goto(`${basePath}/`);
  expect(response?.status()).toBe(200);
  await expect(page.locator('.not-found-page')).toHaveCount(0);
});
