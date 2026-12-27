import { expect, test } from '../helpers/fixtures';

test('a caption callout renders a figure with a caption centred under its image', async ({
  page,
  basePath,
}) => {
  await page.goto(`${basePath}/captions`);
  const figure = page.locator('figure.image-figure').first();
  const image = figure.locator('img');
  const caption = figure.locator('figcaption.image-figure-caption');
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('complete', true);
  await expect(caption).toHaveText('The cover of Sapiens, as listed here.');
  await expect(caption.locator('a')).toHaveAttribute(
    'href',
    '/links-and-embeds',
  );
  const imageBox = (await image.boundingBox())!;
  const captionBox = (await caption.boundingBox())!;
  expect(imageBox.width).toBeCloseTo(320, -1);
  expect(captionBox.x + captionBox.width / 2).toBeCloseTo(
    imageBox.x + imageBox.width / 2,
    -1,
  );
  expect(captionBox.y).toBeGreaterThanOrEqual(imageBox.y + imageBox.height);
});

// Images sized by their wrapper must not collapse inside the figure
test('boxed and external images keep their size in a figure', async ({
  page,
  basePath,
}) => {
  await page.goto(`${basePath}/captions`);
  const figures = page.locator('figure.image-figure');
  const boxed = (await figures.nth(1).locator('img').boundingBox())!;
  expect(boxed.width).toBeCloseTo(300, -1);
  expect(boxed.height).toBeCloseTo(200, -1);
  const external = (await figures.nth(2).locator('img').boundingBox())!;
  expect(external.width).toBeGreaterThan(300);
  expect(external.height).toBeGreaterThan(100);
});
