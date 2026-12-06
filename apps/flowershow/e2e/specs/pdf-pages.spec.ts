import { expect, test } from '../helpers/fixtures';

// "PDFs/Annual Report.pdf" is seeded as a file page with title/description
// metadata (see e2e/helpers/seed.ts); the worker is not run in e2e.
test('PDF file page', async ({ page, basePath }) => {
  await page.goto(`${basePath}/PDFs/Annual+Report`);

  await test.step('renders title, download link and a rendered page', async () => {
    await expect(
      page.getByRole('heading', { name: 'Annual Report', level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: /download/i })).toHaveAttribute(
      'href',
      /Annual%20Report\.pdf$/,
    );
    await expect(page.locator('.react-pdf__Page canvas').first()).toBeVisible();
  });

  await test.step('is listed in the sitemap', async () => {
    const sitemap = await (
      await page.request.get(`${basePath}/sitemap.xml`)
    ).text();
    expect(sitemap).toMatch(/<loc>[^<]*\/PDFs\/Annual\+Report<\/loc>/);
  });
});

test('PDF download', async ({ request, basePath }) => {
  const res = await request.get(`${basePath}/PDFs/Annual%20Report.pdf`);
  expect(res.status()).toBe(200);
  const body = await res.body();
  expect(body.subarray(0, 4).toString()).toBe('%PDF');
});

test('PDF page fits a 390px viewport', async ({ page, basePath }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${basePath}/PDFs/Annual+Report`);
  // react-pdf re-renders the canvas when the width changes, so re-query on
  // every poll instead of holding an element that may detach.
  await expect
    .poll(
      async () => {
        const box = await page
          .locator('.react-pdf__Page canvas')
          .first()
          .boundingBox();
        return box !== null && box.width > 0 && box.width <= 390;
      },
      { timeout: 15000, message: 'PDF canvas renders and fits 390px' },
    )
    .toBe(true);
});
