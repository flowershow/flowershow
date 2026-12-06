import { expect, test } from '../helpers/fixtures';

// "Data/Cities.csv" is seeded as a file page with title/description metadata
// (see e2e/helpers/seed.ts); the worker is not run in e2e.
test('CSV file page', async ({ page, basePath }) => {
  await page.goto(`${basePath}/Data/Cities`);

  await test.step('renders title, download link and the table', async () => {
    await expect(
      page.getByRole('heading', { name: 'Cities', level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: /download/i })).toHaveAttribute(
      'href',
      /Cities\.csv$/,
    );
    // flat-ui Grid: header cells are `.sticky-grid__header`, body cells `.cell`
    await expect(
      page.locator('.sticky-grid__header', { hasText: 'population' }),
    ).toBeVisible();
    await expect(page.getByText('Tokyo', { exact: true })).toBeVisible();
  });

  await test.step('sorts by a column header', async () => {
    // flat-ui makes the first column (city) the sticky sort column, so the
    // grid opens sorted by city ascending: Cairo above Oslo.
    // Sorting by population ascending puts Oslo (709,000) above Cairo.
    const top = async (city: string) =>
      (await page.getByText(city, { exact: true }).boundingBox())?.y ?? NaN;
    expect(await top('Cairo')).toBeLessThan(await top('Oslo'));

    await page
      .locator('.sticky-grid__header', { hasText: 'population' })
      .locator('button.header__icon:not(.header__pin)')
      .click();

    await expect
      .poll(async () => (await top('Oslo')) < (await top('Cairo')))
      .toBe(true);
  });

  await test.step('is listed in the sitemap', async () => {
    const sitemap = await (
      await page.request.get(`${basePath}/sitemap.xml`)
    ).text();
    expect(sitemap).toMatch(/<loc>[^<]*\/Data\/Cities<\/loc>/);
  });
});

test('CSV download', async ({ request, basePath }) => {
  const res = await request.get(`${basePath}/Data/Cities.csv`);
  expect(res.status()).toBe(200);
  expect((await res.text()).startsWith('city,')).toBe(true);
});
