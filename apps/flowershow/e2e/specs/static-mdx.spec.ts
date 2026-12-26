import { expect, test } from '../helpers/fixtures';

// lib/mdx-static-sites.ts switches this on for the e2e test sites. The other
// seeded sites, such as listings, cover MDX pages without it.
test('an MDX page has its text in the HTML, and the browser takes over', async ({
  page,
  basePath,
}) => {
  const url = `${basePath}/static-mdx`;
  const html = await (await page.request.get(url)).text();
  // Without the page data React sends along: only what a reader sees.
  const markup = html.replace(/<script\b[\s\S]*?<\/script>/g, '');
  expect(markup).toContain('Static heading</');
  expect(markup).toContain('Text that is in the HTML.');
  expect(markup).toContain('nested block');
  // In place, not in a hidden block for a script to move. React does that to
  // Suspense content over about 13 KB, and the page is longer than that.
  expect(markup.split(/<div hidden[^>]* id="S:/)[0]).toContain(
    'The last line.',
  );
  expect(markup).not.toContain('Hidden note');
  // Nothing from the page runs on the server.
  expect(markup).not.toContain('computed in the browser');

  const problems: string[] = [];
  page.on('console', (message) => {
    if (/hydration failed|didn't match/i.test(message.text()))
      problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(url);
  const content = page.locator('#mdxpage');
  await expect(content).toContainText('This part is computed in the browser.');
  await expect(content.getByText('Text that is in the HTML.')).toHaveCount(1);
  await expect(content.locator('#static-heading')).toHaveCount(1);
  expect(problems).toEqual([]);
});
