import { signInAs } from '../helpers/auth';
import { expectCustomCssLinked } from '../helpers/custom-css';
import { expect, test } from '../helpers/fixtures';
import {
  FREE_SITE_SUBDOMAIN,
  PASSWORD_SITE,
  PASSWORD_SITE_BASE_URL,
  PASSWORD_SITE_PASSWORD,
  PASSWORD_SITE_SUBDOMAIN,
  ROLES_EDITOR,
  resetPasswordSiteMembers,
  TEST_USER,
} from '../helpers/seed';

test.describe('Password-protected site', () => {
  test.describe('unauthenticated', () => {
    test('robots.txt disallows everything', async ({ page }) => {
      const res = await page.request.get('/robots.txt');
      const body = await res.text();
      expect(body).toMatch(
        /^# http:\/\/[^\n]+\nUser-agent: \*\nDisallow: \/\n$/,
      );
      expect(body).not.toContain('Sitemap:');
    });

    test('root sitemap omits the password site', async ({ page }) => {
      const root =
        process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'my.flowershow.local:3000';
      const res = await page.request.get(`http://${root}/sitemap.xml`);
      expect(res.ok()).toBe(true);
      const body = await res.text();
      expect(body).toContain(FREE_SITE_SUBDOMAIN);
      expect(body).not.toContain(PASSWORD_SITE_SUBDOMAIN);
    });

    test('sign-in page is noindex and carries no description', async ({
      page,
    }) => {
      const res = await page.goto('/_login');
      expect(res?.headers()['x-robots-tag'] ?? '').toContain('noindex');
      await expect(page.locator('meta[name="description"]')).toHaveCount(0);
      await expect(page.locator('meta[property="og:description"]')).toHaveCount(
        0,
      );
      await expect(
        page.locator('meta[name="twitter:description"]'),
      ).toHaveCount(0);
    });

    test('page access redirects to login', async ({ page }) => {
      await page.goto('/');
      expect(page.url()).toContain('/_login');
    });

    test('non-image raw file redirects to login', async ({ page }) => {
      await page.goto('/basic-syntax.md');
      expect(page.url()).toContain('/_login');
    });

    test('html raw file redirects to login', async ({ page }) => {
      await page.goto('/docs/test.html');
      expect(page.url()).toContain('/_login');
    });

    test('custom.css redirects to login', async ({ page }) => {
      await page.goto('/custom.css');
      expect(page.url()).toContain('/_login');
    });

    test('a page named like a file redirects to login', async ({ page }) => {
      await page.goto('/named-like-files/Node.js');
      expect(page.url()).toContain('/_login');
    });

    test('llms.txt redirects to login', async ({ page }) => {
      await page.goto('/llms.txt');
      expect(page.url()).toContain('/_login');
    });

    test('direct API call to non-image raw file returns 401', async ({
      page,
      baseURL,
    }) => {
      const response = await page.request.get(
        `${baseURL}/api/raw/${TEST_USER.username}/${PASSWORD_SITE.projectName}/basic-syntax.md`,
      );
      expect(response.status()).toBe(401);
    });

    test('restricted image behind the gate: anonymous redirected', async ({
      page,
    }) => {
      const res = await page.request.get('/assets/image.jpg', {
        maxRedirects: 0,
      });
      expect(res.status()).toBe(307);
      expect(res.headers()['location']).toContain('/_login');
    });

    test('direct API image call returns 401 without the cookie', async ({
      page,
      baseURL,
    }) => {
      const res = await page.request.get(
        `${baseURL}/api/raw/${TEST_USER.username}/${PASSWORD_SITE.projectName}/assets/image.jpg`,
      );
      expect(res.status()).toBe(401);
    });

    test('annotations API returns 404 without the access cookie', async ({
      page,
    }) => {
      const response = await page.request.get(
        `/api/sites/id/${PASSWORD_SITE.id}/annotations?path=annotations-demo.md`,
      );
      expect(response.status()).toBe(404);
    });
  });

  test.describe('authenticated', () => {
    test.beforeEach(async ({ page, baseURL }) => {
      const response = await page.request.post(
        `${baseURL}/api/sites/id/${PASSWORD_SITE.id}/login`,
        { form: { password: PASSWORD_SITE_PASSWORD } },
      );
      expect(response.status()).toBe(200);
    });

    test('login form ignores an external returnTo', async ({ page }) => {
      await page.context().clearCookies();
      await page.goto('/_login?returnTo=https%3A%2F%2Fexample.com%2F');
      await page.getByLabel('Visitor password').fill(PASSWORD_SITE_PASSWORD);
      await page
        .getByRole('button', { name: 'Continue with password' })
        .click();
      await expect(page).not.toHaveURL(/\/_login/);
      expect(new URL(page.url()).host).toBe(
        new URL(PASSWORD_SITE_BASE_URL).host,
      );
    });

    test('page is accessible', async ({ page }) => {
      await page.goto('/');
      expect(page.url()).not.toContain('/_login');
      await expect(page.locator('body')).toBeVisible();
    });

    test('non-image raw file is accessible', async ({ page }) => {
      const response = await page.goto('/basic-syntax.md');
      expect(page.url()).not.toContain('/_login');
      expect(response?.status()).toBe(200);
    });

    test('restricted image behind the gate: cookie streams privately', async ({
      page,
    }) => {
      const res = await page.request.get('/assets/image.jpg');
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toContain('image/jpeg');
      expect(res.headers()['cache-control']).toBe('private, max-age=300');
      expect(res.headers()['x-content-type-options']).toBe('nosniff');
    });

    test('a page named like a file is accessible', async ({ page }) => {
      const response = await page.goto('/named-like-files/Node.js');
      expect(response?.status()).toBe(200);
      await expect(page.locator('#mdxpage')).toContainText('about Node');
    });

    test('Copy page copies the Markdown (flowershow-5qz.1)', async ({
      page,
      context,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.goto('/basic-syntax');
      const actions = page.locator('.page-header-actions .page-actions');
      await actions.getByRole('button', { name: /Copy page/ }).click();
      await expect(actions).toContainText('Copied');
      expect(
        await page.evaluate(() => navigator.clipboard.readText()),
      ).toContain('title: Basic Syntax');
    });

    test('html raw file is accessible', async ({ page }) => {
      const response = await page.goto('/docs/test.html');
      expect(page.url()).not.toContain('/_login');
      expect(response?.status()).toBe(200);
    });

    test('llms.txt is never generated, even with enableLlmsTxt on', async ({
      page,
    }) => {
      const response = await page.request.get('/llms.txt');
      expect(response.status()).toBe(404);
    });

    test('custom.css is a privately cached same-origin stylesheet', async ({
      page,
    }) => {
      await expectCustomCssLinked(page, '/subfolder/nested-page', {
        cacheScope: 'private',
      });
    });

    test('annotations API works after login', async ({ page }) => {
      const response = await page.request.get(
        `/api/sites/id/${PASSWORD_SITE.id}/annotations?path=annotations-demo.md`,
      );
      expect(response.status()).toBe(200);
      expect(Array.isArray((await response.json()).annotations)).toBe(true);
    });
  });

  // Signing in with a Flowershow account instead of the password (private
  // sites PR 2a), on a subdomain; the custom-domain spec covers the other host
  // kind. ROLES_EDITOR is an editor of this (Premium) site.
  test.describe('signed-in members', () => {
    test.beforeEach(async () => {
      await resetPasswordSiteMembers();
    });

    test('an editor signs in and reads without the password', async ({
      page,
      context,
    }) => {
      await signInAs(context, ROLES_EDITOR);
      await page.goto('/_login');
      const href = await page
        .getByRole('link', { name: 'Sign in or sign up', exact: true })
        .getAttribute('href');
      expect(href).toMatch(/^\/_flowershow\/site\/signin\?return=/);
      // The whole handshake: subdomain -> cloud authorize -> callback here.
      await page.goto(href as string);

      const url = new URL(page.url());
      expect(url.host).toBe(new URL(PASSWORD_SITE_BASE_URL).host);
      expect(url.pathname).not.toBe('/_login');
      expect((await page.request.get('/basic-syntax.md')).status()).toBe(200);
      expect(
        (
          await page.request.get(
            `/api/raw/${TEST_USER.username}/${PASSWORD_SITE.projectName}/basic-syntax.md`,
          )
        ).status(),
      ).toBe(200);
    });
  });
});
