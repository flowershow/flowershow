import { expect, type Locator, test } from '../helpers/fixtures';

// The E2E server is a non-production deployment, where next.config.mjs sets
// `images.unoptimized` (so `src` is the direct asset URL, not `/_next/image?url=`
// and there is no `srcset`). Optimization itself is Next.js's behaviour; assert
// what Flowershow owns: the image renders, resolves to a site file, and carries
// its intrinsic dimensions.
const expectResolvedImage = async (img: Locator) => {
  await expect(img).toHaveAttribute('src', /.+/);
  await expect(img).toHaveAttribute('data-fs-resolved-file-path', /.+/);
  await expect(img).toHaveAttribute('data-fs-intrinsic-width', /^\d+$/);
  await expect(img).toHaveAttribute('data-fs-intrinsic-height', /^\d+$/);
};

test('Links', async ({ page, basePath }) => {
  await page.goto(`${basePath}/links-and-embeds`);
  const content = page.locator('#mdxpage');

  // ── CommonMark Links ──────────────────────────────────────────

  await test.step('CM: internal link to home resolves to site path', async () => {
    const link = content.locator('a', { hasText: 'Internal link to home' });
    await expect(link).toHaveAttribute('href', basePath + '/');
  });

  await test.step('CM: internal link to page resolves to site path', async () => {
    const link = content.locator('a', {
      hasText: 'Internal link to basic syntax',
    });
    await expect(link).toHaveAttribute('href', `${basePath}/basic-syntax`);
  });

  await test.step('CM: external link has correct href', async () => {
    const link = content.locator('a', { hasText: /^External link$/ });
    await expect(link).toHaveAttribute('href', 'https://example.com');
  });

  await test.step('CM: anchor link points to heading id', async () => {
    const link = content.locator('a', { hasText: 'Link to anchor' });
    await expect(link).toHaveAttribute('href', '#anchor-target');
  });

  await test.step('CM: link to nested page resolves path', async () => {
    const link = content.locator('a', { hasText: /^Link to nested page$/ });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/subfolder/nested-page`,
    );
  });

  await test.step('CM: link with title has title attribute', async () => {
    const link = content.locator('a', { hasText: 'Link with title' });
    await expect(link).toHaveAttribute('href', 'https://example.com');
    await expect(link).toHaveAttribute('title', 'Example Title');
  });

  await test.step('CM: dot-slash relative link resolves', async () => {
    const link = content.locator('a', {
      hasText: 'Dot-slash link to basic syntax',
    });
    await expect(link).toHaveAttribute('href', `${basePath}/basic-syntax`);
  });

  await test.step('CM: dot-slash relative link to nested page resolves', async () => {
    const link = content.locator('a', {
      hasText: 'Dot-slash link to nested page',
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/subfolder/nested-page`,
    );
  });

  await test.step('CM: link to README resolves to folder path', async () => {
    const link = content.locator('a', {
      hasText: 'Link to subfolder readme',
    });
    await expect(link).toHaveAttribute(
      'href',
      new RegExp(`^${basePath}/subfolder/?$`),
    );
  });

  // ── Obsidian Wiki Links ───────────────────────────────────────

  await test.step('wiki: simple link renders with internal class', async () => {
    const link = content.locator('a.internal', { hasText: /^basic-syntax$/ });
    await expect(link).toHaveAttribute('href', `${basePath}/basic-syntax`);
  });

  await test.step('wiki: link with alias shows alias text', async () => {
    const link = content.locator('a.internal', {
      hasText: 'Custom Link Text',
    });
    await expect(link).toHaveAttribute('href', `${basePath}/basic-syntax`);
  });

  await test.step('wiki: link to index resolves to site root', async () => {
    const link = content.locator('a.internal', { hasText: /^index$/ });
    await expect(link).toHaveAttribute('href', new RegExp(`^${basePath}/?$`));
  });

  await test.step('wiki: shortest-possible matches nested page', async () => {
    const link = content.locator('a.internal', { hasText: /^nested-page$/ });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/subfolder/nested-page`,
    );
  });

  await test.step('wiki: explicit path to nested page', async () => {
    const link = content.locator('a.internal', {
      hasText: /^subfolder\/nested-page$/,
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/subfolder/nested-page`,
    );
  });

  await test.step('wiki: link with heading fragment', async () => {
    const link = content.locator('a.internal', {
      hasText: /^nested-page#section-one$/,
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/subfolder/nested-page#section-one`,
    );
  });

  await test.step('wiki: link with heading and alias', async () => {
    const link = content.locator('a.internal', {
      hasText: 'Nested Section Link',
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/subfolder/nested-page#section-one`,
    );
  });

  await test.step('wiki: non-existent target gets "new" class', async () => {
    const link = content.locator('a.internal.new', {
      hasText: 'nonexistent-page',
    });
    await expect(link).toBeVisible();
  });

  await test.step('wiki: README link resolves to folder path', async () => {
    const link = content.locator('a.internal', {
      hasText: /^subfolder\/README$/,
    });
    await expect(link).toHaveAttribute(
      'href',
      new RegExp(`^${basePath}/subfolder/?$`),
    );
  });

  await test.step('wiki: file name with spaces encodes spaces as +', async () => {
    const link = content.locator('a.internal', {
      hasText: /^my file with spaces$/,
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/my+file+with+spaces`,
    );
  });

  await test.step('wiki: path with spaces in folder and file encodes each segment', async () => {
    const link = content.locator('a.internal', {
      hasText: /^folder with spaces\/my file with spaces$/,
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/folder+with+spaces/my+file+with+spaces`,
    );
  });

  await test.step('wiki: special characters in file name are percent-encoded', async () => {
    const link = content.locator('a.internal', {
      hasText: /^file with spaces & special \(chars\)$/,
    });
    await expect(link).toHaveAttribute(
      'href',
      `${basePath}/file+with+spaces+%26+special+(chars)`,
    );
  });

  // ── Raw HTML Links ──────────────────────────────────────────

  await test.step('HTML: external link without explicit target gets _blank', async () => {
    const link = content.locator('a', {
      hasText: 'HTML external link default',
    });
    await expect(link).toHaveAttribute('href', 'https://example.com');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  await test.step('HTML: external link with target="_self" keeps _self', async () => {
    const link = content.locator('a', {
      hasText: 'HTML external link target self',
    });
    await expect(link).toHaveAttribute('href', 'https://example.com');
    await expect(link).toHaveAttribute('target', '_self');
    await expect(link).not.toHaveAttribute('rel');
  });

  await test.step('HTML: external link with target="_top" keeps _top', async () => {
    const link = content.locator('a', {
      hasText: 'HTML external link target top',
    });
    await expect(link).toHaveAttribute('href', 'https://example.com');
    await expect(link).toHaveAttribute('target', '_top');
    await expect(link).not.toHaveAttribute('rel');
  });

  await test.step('HTML: internal link does not get target or rel', async () => {
    const link = content.locator('a', {
      hasText: 'HTML internal link',
    });
    await expect(link).toHaveAttribute('href', `${basePath}/local-page`);
    await expect(link).not.toHaveAttribute('target');
    await expect(link).not.toHaveAttribute('rel');
  });

  // ── CommonMark Embeds ─────────────────────────────────────────

  const cmEmbeds = content.getByTestId('commonmark-embeds');
  await cmEmbeds.scrollIntoViewIfNeeded();
  // Use locator('img') instead of getByRole('img'): resized images have alt=""
  // (presentational to ARIA), and click-to-enlarge images carry role="button".
  await expect(cmEmbeds.locator('img')).toHaveCount(5);

  await test.step('CM embed: image renders with alt text', async () => {
    const img = cmEmbeds.locator('img').nth(0);
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('alt', 'CM image');
    await expectResolvedImage(img);
  });

  await test.step('CM embed: image with title has title attribute', async () => {
    const img = cmEmbeds.locator('img').nth(1);
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('alt', 'CM image with title');
    await expect(img).toHaveAttribute('title', 'Image Title');
    await expectResolvedImage(img);
  });

  await test.step('CM embed: image with width-only resize has data-fs-width', async () => {
    const img = cmEmbeds.locator('img').nth(2);
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('data-fs-width', '300');
    await expect(img).not.toHaveAttribute('data-fs-height');
    await expectResolvedImage(img);
  });

  await test.step('CM embed: image with WxH resize has both data attributes', async () => {
    const img = cmEmbeds.locator('img').nth(3);
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('data-fs-width', '300');
    await expect(img).toHaveAttribute('data-fs-height', '200');
    await expectResolvedImage(img);
  });

  await test.step('CM embed: small image is not stretched beyond intrinsic width', async () => {
    const img = cmEmbeds.locator('img').nth(4);
    await expect(img).toBeVisible();
    await expectResolvedImage(img);
    const intrinsicWidth = await img.getAttribute('data-fs-intrinsic-width');
    await expect(img).toHaveCSS('max-width', `${intrinsicWidth}px`);
  });

  // ── Obsidian Embeds ───────────────────────────────────────────

  const obsidianEmbeds = content.getByTestId('obsidian-embeds');
  await obsidianEmbeds.scrollIntoViewIfNeeded();
  // locator('img'), not getByRole('img'): zoomable images have role="button".
  await expect(obsidianEmbeds.locator('img')).toHaveCount(4);

  await test.step('wiki embed: image renders', async () => {
    const img = obsidianEmbeds.locator('img').first();
    await expect(img).toBeVisible();
    // Click-to-enlarge: the image itself is the lightbox trigger.
    await expect(img).toHaveAttribute('role', 'button');
    await expectResolvedImage(img);
    await expect(img).not.toHaveAttribute('data-fs-width', /.+/);
    await expect(img).not.toHaveAttribute('data-fs-height', /.+/);
  });

  await test.step('wiki embed: image with width has data-fs-width', async () => {
    const img = obsidianEmbeds.locator('img').nth(1);
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('data-fs-width', '300');
    await expect(img).not.toHaveAttribute('data-fs-height', '300');
    await expectResolvedImage(img);
  });

  await test.step('wiki embed: small image is not stretched beyond intrinsic width', async () => {
    const img = obsidianEmbeds.locator('img').nth(3);
    await expect(img).toBeVisible();
    await expectResolvedImage(img);
    const intrinsicWidth = await img.getAttribute('data-fs-intrinsic-width');
    await expect(img).toHaveCSS('max-width', `${intrinsicWidth}px`);
  });

  await test.step('wiki embed: image with dimensions has both data attributes', async () => {
    const img = obsidianEmbeds.locator('img').nth(2);
    await expect(img).toBeVisible();
    await expectResolvedImage(img);
    await expect(img).toHaveAttribute('data-fs-width', '300');
    await expect(img).toHaveAttribute('data-fs-height', '200');
  });
});

test('Relative links on nested page', async ({ page, basePath }) => {
  await page.goto(`${basePath}/subfolder/nested-page`);
  const nestedContent = page.locator('#mdxpage');

  await test.step('nested: parent-relative link (../) resolves to root page', async () => {
    const link = nestedContent.locator('a', {
      hasText: 'Parent-relative link to basic syntax',
    });
    await expect(link).toHaveAttribute('href', `${basePath}/basic-syntax`);
  });

  await test.step('nested: dot-slash link (./README.md) resolves to folder path', async () => {
    const link = nestedContent.locator('a', {
      hasText: 'Dot-slash link to readme',
    });
    await expect(link).toHaveAttribute(
      'href',
      new RegExp(`^${basePath}/subfolder/?$`),
    );
  });
});

test('a page named like a file opens, directly and from a link', async ({
  page,
  basePath,
}) => {
  const response = await page.goto(`${basePath}/named-like-files/Node.js`);
  expect(response?.status()).toBe(200);
  await expect(page.locator('#mdxpage')).toContainText('about Node, not code');

  await page.goto(`${basePath}/named-like-files/links`);
  await page.locator('#mdxpage').getByRole('link', { name: 'Node.js' }).click();
  await expect(page).toHaveURL(/\/named-like-files\/Node\.js$/);
  await expect(page.locator('#mdxpage')).toContainText('about Node, not code');
});
