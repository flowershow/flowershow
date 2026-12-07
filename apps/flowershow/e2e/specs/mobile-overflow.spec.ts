import { expect, test } from '../helpers/fixtures';

test('long code lines, URLs and words do not make the page scroll sideways on phones', async ({
  page,
  basePath,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${basePath}/wide-content`);

  const pre = page.locator('#mdxpage pre');
  await expect(pre).toBeVisible();

  const pageWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  expect(pageWidth).toBeLessThanOrEqual(375);

  // The code block scrolls on its own instead of wrapping.
  expect(await pre.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
});
