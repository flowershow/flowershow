import { expect, test } from '../helpers/fixtures';

// flowershow-bva8: the text's opening h1 is hidden when it repeats the title
test('Under a hero, an opening h1 shows unless it repeats the hero title', async ({
  page,
  basePath,
}) => {
  const heroTitle = page.locator('.page-hero-title');
  const heading = page.locator('#mdxpage h1');

  await page.goto(`${basePath}/hero-own-heading`);
  await expect(heroTitle).toHaveText('Places to grow');
  await expect(heading).toHaveText('An emerging field');
  await expect(heading).toBeVisible();

  await page.goto(`${basePath}/hero-same-heading`);
  await expect(heroTitle).toHaveText('Places to grow');
  await expect(heading).toBeHidden();
});

test('Without a hero, the page header has the title and an opening h1 is hidden', async ({
  page,
  basePath,
}) => {
  await page.goto(`${basePath}/hero-off`);
  await expect(page.locator('.page-header-title')).toHaveText('Places to grow');
  await expect(page.locator('#mdxpage h1')).toBeHidden();
});
