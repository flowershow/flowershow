import { expect, test } from '../helpers/fixtures';

test('a caption callout renders a figure with a caption as wide as its image', async ({
  page,
  basePath,
}) => {
  await page.goto(`${basePath}/captions`);
  const figure = page.locator('figure.image-figure');
  const image = figure.locator('img');
  const caption = figure.locator('figcaption.image-figure-caption');
  await expect(image).toBeVisible();
  await expect(caption).toHaveText('The cover of Sapiens, as listed here.');
  await expect(caption.locator('a')).toHaveAttribute(
    'href',
    '/links-and-embeds',
  );
  const imageBox = (await image.boundingBox())!;
  const captionBox = (await caption.boundingBox())!;
  expect(imageBox.width).toBeCloseTo(320, -1);
  expect(captionBox.width).toBeCloseTo(imageBox.width, -1);
  expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height);
});
