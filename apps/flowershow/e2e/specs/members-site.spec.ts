import type { BrowserContext, Page } from '@playwright/test';
import { CLOUD, type E2EUser, signInAs } from '../helpers/auth';
import { expect, test } from '../helpers/fixtures';
import {
  FREE_SITE_SUBDOMAIN,
  getPrisma,
  MEMBERS_COMMENTER,
  MEMBERS_SITE,
  MEMBERS_SITE_BASE_URL,
  MEMBERS_SITE_SUBDOMAIN,
  MEMBERS_VIEWER,
  ROLES_EDITOR,
  resetMembersSiteMembers,
  TEST_USER,
} from '../helpers/seed';
import { trpcMutation, trpcQuery } from '../helpers/trpc';

// A members-only site on its Flowershow subdomain (private sites PR 2b); the
// custom-domain spec covers the other host kind. In order, in one worker:
// tests remove members and switch who can read, and each resets both first.
test.describe.configure({ mode: 'default' });

test.beforeEach(async () => {
  await resetMembersSiteMembers([MEMBERS_SITE.id]);
});

const SITE_HOST = new URL(MEMBERS_SITE_BASE_URL).host;
const RAW = `/api/raw/${TEST_USER.username}/${MEMBERS_SITE.projectName}/basic-syntax.md`;
const NO_ACCESS =
  "You're signed in, but this account doesn't have access to this site. Ask the person who runs it.";
const PANEL = { name: 'Comments' } as const;

/**
 * Sign in to the site the way a reader does: the account session, then the
 * site's sign-in handshake (site host -> cloud authorize -> callback here).
 * A member going to the subdomain goes through without a confirm page.
 */
async function signIn(page: Page, context: BrowserContext, user: E2EUser) {
  await signInAs(context, user);
  await page.goto('/_flowershow/site/signin?return=%2F');
}

/** Same as `selectText` in annotations.spec.ts: waits for the body to stream in. */
async function selectText(page: Page, needle: string) {
  await page.waitForFunction((text) => {
    const root = document.getElementById('page-main');
    if (!root) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = (node as Text).data.indexOf(text);
      if (index !== -1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + text.length);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        return true;
      }
    }
    return false;
  }, needle);
}

async function expectLoginRedirect(page: Page, path: string) {
  const res = await page.request.get(path, { maxRedirects: 0 });
  expect(res.status(), path).toBe(307);
  expect(res.headers()['location'], path).toContain('/_login');
}

test.describe('anonymous', () => {
  test('pages, raw files, images and generated files redirect to /_login; the API answers 401/404', async ({
    page,
  }) => {
    for (const path of ['/', '/basic-syntax.md', '/assets/image.jpg']) {
      await expectLoginRedirect(page, path);
    }
    await page.goto('/llms.txt');
    expect(new URL(page.url()).pathname).toBe('/_login');

    expect((await page.request.get(RAW)).status()).toBe(401);
    expect(
      (
        await page.request.get(
          `/api/raw/${TEST_USER.username}/${MEMBERS_SITE.projectName}/assets/image.jpg`,
        )
      ).status(),
    ).toBe(401);
    expect(
      (
        await page.request.get(
          `/api/sites/id/${MEMBERS_SITE.id}/annotations?path=annotations-demo.md`,
        )
      ).status(),
    ).toBe(404);
  });

  test('the sign-in page says the site is private, offers Sign in, is noindex and has no description', async ({
    page,
  }) => {
    const res = await page.goto('/');
    const url = new URL(page.url());
    expect(url.host).toBe(SITE_HOST);
    expect(url.pathname).toBe('/_login');
    expect(res?.headers()['x-robots-tag'] ?? '').toContain('noindex');
    await expect(
      page.getByRole('heading', { name: 'This site is private' }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Sign in or sign up', exact: true }),
    ).toHaveAttribute('href', /^\/_flowershow\/site\/signin\?return=%2F$/);
    // No password form: there is no password on a members-only site.
    await expect(page.locator('input[name="password"]')).toHaveCount(0);
    // Social cards are on, so the missing descriptions below are not vacuous.
    await expect(page.locator('meta[property="og:title"]')).toHaveCount(1);
    await expect(page.locator('meta[name="description"]')).toHaveCount(0);
    await expect(page.locator('meta[property="og:description"]')).toHaveCount(
      0,
    );
    await expect(page.locator('meta[name="twitter:description"]')).toHaveCount(
      0,
    );
  });

  test('the password endpoint refuses: there is no password to guess', async ({
    page,
  }) => {
    const res = await page.request.post(
      `/api/sites/id/${MEMBERS_SITE.id}/login`,
      { form: { password: 'any-password-at-all' } },
    );
    expect(res.status()).toBe(400);
    await expectLoginRedirect(page, '/');
  });

  test('robots.txt disallows everything; root sitemap omits the site', async ({
    page,
  }) => {
    const robots = await (await page.request.get('/robots.txt')).text();
    expect(robots).toMatch(
      /^# http:\/\/[^\n]+\nUser-agent: \*\nDisallow: \/\n$/,
    );
    expect(robots).not.toContain('Sitemap:');

    const root =
      process.env.NEXT_PUBLIC_ROOT_DOMAIN ?? 'my.flowershow.local:3000';
    const res = await page.request.get(`http://${root}/sitemap.xml`);
    expect(res.ok()).toBe(true);
    const sitemap = await res.text();
    expect(sitemap).toContain(FREE_SITE_SUBDOMAIN);
    expect(sitemap).not.toContain(MEMBERS_SITE_SUBDOMAIN);
  });
});

test.describe('uninvited, signed in', () => {
  test('the handshake ends on the no-access page without the email; raw files stay 401', async ({
    page,
    context,
  }) => {
    await signInAs(context, ROLES_EDITOR);
    await page.goto('/_flowershow/site/signin?return=%2F');
    // Not a member: cloud authorize asks before it identifies them to the site.
    expect(new URL(page.url()).host).toBe(new URL(CLOUD).host);
    await expect(
      page.getByRole('heading', { name: `Continue to ${SITE_HOST}?` }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(
      (url) => url.host === SITE_HOST && url.pathname === '/_login',
    );

    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    // Never the account's email on a site host: the site's own HTML shares this origin.
    await expect(page.getByText(ROLES_EDITOR.email)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Use a different account' }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Sign in or sign up', exact: true }),
    ).toHaveCount(0);

    expect((await page.request.get(RAW)).status()).toBe(401);
    await expectLoginRedirect(page, '/basic-syntax.md');
  });

  test('direct cloud-host calls are refused', async ({ page, context }) => {
    // Anonymous first, then signed in to the dashboard as a non-member.
    expect(
      await trpcQuery(page, 'site.getSiteTree', { siteId: MEMBERS_SITE.id }),
    ).toMatchObject({ code: 'UNAUTHORIZED' });
    await signInAs(context, ROLES_EDITOR);
    expect(
      await trpcQuery(page, 'site.getSiteTree', { siteId: MEMBERS_SITE.id }),
    ).toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

test.describe('invited, not yet a member', () => {
  const invite = { siteId: MEMBERS_SITE.id, email: ROLES_EDITOR.email };
  const cleanUp = async () => {
    await getPrisma().siteInvite.deleteMany({ where: invite });
    await getPrisma().siteMember.deleteMany({
      where: { siteId: MEMBERS_SITE.id, userId: ROLES_EDITOR.id },
    });
    await getPrisma().user.update({
      where: { id: ROLES_EDITOR.id },
      data: { emailVerified: null },
    });
  };
  test.beforeEach(cleanUp);
  test.afterEach(cleanUp);

  test('opening the sign-in link in another browser accepts the invite and lands on the page', async ({
    page,
    context,
  }) => {
    await getPrisma().siteInvite.create({
      data: {
        ...invite,
        role: 'VIEWER',
        tokenHash: 'e2e-late-sign-in-link',
        invitedBy: TEST_USER.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    await page.goto('/_flowershow/site/signin?return=%2Fbasic-syntax.md');
    const next = new URL(page.url()).searchParams.get('callbackUrl')!;

    await context.clearCookies({ name: /fs_site_state$/ });
    // As the email link does: verifies the address, then signs in.
    await getPrisma().user.update({
      where: { id: ROLES_EDITOR.id },
      data: { emailVerified: new Date() },
    });
    await signInAs(context, ROLES_EDITOR);
    await page.goto(new URL(next, CLOUD).href);
    // Asked once: the restart after it goes straight through as a member.
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.waitForURL(
      (url) => url.host === SITE_HOST && url.pathname === '/basic-syntax.md',
    );
    expect((await page.request.get(RAW)).status()).toBe(200);
  });
});

test.describe('viewer', () => {
  test('a used or expired email link keeps the site: on the login page, and straight there when signed in', async ({
    page,
    context,
  }) => {
    await page.goto('/_flowershow/site/signin?return=%2Fbasic-syntax.md');
    const next = new URL(page.url()).searchParams.get('callbackUrl')!;
    const link = new URL('/api/auth/callback/email', CLOUD);
    link.searchParams.set('callbackUrl', new URL(next, CLOUD).href);
    link.searchParams.set('token', 'used-or-expired');
    link.searchParams.set('email', MEMBERS_VIEWER.email);

    // The login page names the site, and does not pitch publishing.
    await expect(
      page.getByRole('heading', {
        name: `Sign in to continue to ${SITE_HOST}`,
      }),
    ).toBeVisible();
    await expect(page.getByText('Turn your markdown')).toHaveCount(0);

    // Signed out: told why, and signing in from here still leads to the site.
    await page.goto(link.href);
    const login = new URL(page.url());
    expect(login.pathname).toBe('/login');
    expect(login.searchParams.get('callbackUrl')).toBe(
      new URL(next, CLOUD).href,
    );
    await expect(
      page.getByText('This sign-in link has expired or has already been used'),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', {
        name: `Sign in to continue to ${SITE_HOST}`,
      }),
    ).toBeVisible();

    // Signed in already: on to the page, not the dashboard.
    await signInAs(context, MEMBERS_VIEWER);
    await page.goto(link.href);
    const url = new URL(page.url());
    expect(url.host).toBe(SITE_HOST);
    expect(url.pathname).toBe('/basic-syntax.md');
  });

  test('a sign-in link opened late or in another browser still ends on the site', async ({
    page,
    context,
  }) => {
    // Start signed out, as someone waiting for the email link would.
    await page.goto('/_flowershow/site/signin?return=%2Fbasic-syntax.md');
    const login = new URL(page.url());
    expect(login.pathname).toBe('/login');
    const next = login.searchParams.get('callbackUrl')!;

    // The link signs them in, in a browser without the site's state cookie.
    await context.clearCookies({ name: /fs_site_state$/ });
    await signInAs(context, MEMBERS_VIEWER);
    await page.goto(new URL(next, CLOUD).href);

    const url = new URL(page.url());
    expect(url.host).toBe(SITE_HOST);
    expect(url.pathname).toBe('/basic-syntax.md');
    expect((await page.request.get(RAW)).status()).toBe(200);
  });

  test('reads pages, raw files and privately cached images', async ({
    page,
    context,
  }) => {
    await signIn(page, context, MEMBERS_VIEWER);
    const url = new URL(page.url());
    expect(url.host).toBe(SITE_HOST);
    expect(url.pathname).toBe('/');
    await expect(page.locator('#mdxpage')).toBeVisible();

    expect((await page.request.get('/basic-syntax.md')).status()).toBe(200);
    expect((await page.request.get(RAW)).status()).toBe(200);
    const image = await page.request.get('/assets/image.jpg');
    expect(image.status()).toBe(200);
    expect(image.headers()['content-type']).toContain('image/jpeg');
    expect(image.headers()['cache-control']).toBe('private, max-age=300');
  });

  test('sees comments but cannot leave one', async ({ page, context }) => {
    await signIn(page, context, MEMBERS_VIEWER);
    const annotations = await page.request.get(
      `/api/sites/id/${MEMBERS_SITE.id}/annotations?path=annotations-demo.md`,
    );
    expect(annotations.status()).toBe(200);
    expect(Array.isArray((await annotations.json()).annotations)).toBe(true);

    await page.goto('/annotations-demo');
    await expect(page.locator('.fs-comments-bar')).toContainText(
      'Ask for commenter access',
    );
    await selectText(page, 'quick brown fox');
    const comment = page.getByRole('button', { name: 'Comment', exact: true });
    await expect(comment).toBeDisabled();
    await expect(comment).toHaveAttribute('title', 'Ask for commenter access');
  });

  test('sees the shared site on the dashboard, and that they can publish too', async ({
    page,
    context,
  }) => {
    await signInAs(context, MEMBERS_VIEWER);
    await page.goto(CLOUD);
    await expect(
      page.getByRole('heading', { name: 'Shared with me' }),
    ).toBeVisible();
    await expect(
      page.getByText('You can publish your own site too'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Create your first site' }).click();
    await expect(
      page.getByRole('heading', { name: 'Create a new site' }),
    ).toBeVisible();
  });

  test('someone with a site of their own is not told they can publish', async ({
    page,
    context,
  }) => {
    await signInAs(context, TEST_USER);
    await page.goto(CLOUD);
    await expect(page.getByRole('button', { name: 'New Site' })).toBeVisible();
    await expect(
      page.getByText('You can publish your own site too'),
    ).toHaveCount(0);
  });

  test('is locked out on the next request after removal', async ({
    page,
    context,
  }) => {
    await signIn(page, context, MEMBERS_VIEWER);
    expect(new URL(page.url()).pathname).toBe('/');

    await getPrisma().siteMember.delete({
      where: {
        siteId_userId: { siteId: MEMBERS_SITE.id, userId: MEMBERS_VIEWER.id },
      },
    });

    // Same cookie, no role: the role is derived per request, never stored.
    await page.goto('/');
    expect(new URL(page.url()).pathname).toBe('/_login');
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    expect((await page.request.get(RAW)).status()).toBe(401);
  });
});

test.describe('commenter', () => {
  test('leaves a note under their account name, and a viewer sees it', async ({
    page,
    context,
    browser,
  }, testInfo) => {
    const note = `e2e members note ${Date.now()}`;
    await signIn(page, context, MEMBERS_COMMENTER);
    await page.goto('/annotations-demo');
    await expect(page.locator('.fs-comments-bar')).toContainText(
      'Select text to comment',
    );
    await selectText(page, 'quick brown fox');
    // Enabled once `/me` says this account may comment.
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.getByLabel('Comment', { exact: true }).fill(note);
    // The server names the note from the account: no name field.
    await expect(page.getByLabel('Your name (optional)')).toHaveCount(0);
    await page.getByRole('button', { name: 'Post', exact: true }).click();
    const panel = page.getByRole('complementary', PANEL);
    await expect(panel).toContainText(note);
    await expect(panel).toContainText(MEMBERS_COMMENTER.name);

    const viewerContext = await browser.newContext({
      baseURL: testInfo.project.use.baseURL,
    });
    try {
      const viewer = await viewerContext.newPage();
      await signIn(viewer, viewerContext, MEMBERS_VIEWER);
      await viewer.goto('/annotations-demo');
      await viewer.getByRole('button', { name: 'Show comments' }).click();
      const viewerPanel = viewer.getByRole('complementary', PANEL);
      await expect(viewerPanel).toContainText(note);
      await expect(viewerPanel).toContainText(MEMBERS_COMMENTER.name);
    } finally {
      await viewerContext.close();
    }
  });
});

test.describe('owner', () => {
  test('switches Who can read, and a stranger is refused on the very next load', async ({
    page,
    context,
    request,
  }) => {
    await signInAs(context, TEST_USER);
    const setReadAccess = async (mode: string, password?: string) =>
      expect(
        await trpcMutation(page, 'site.setReadAccess', {
          id: MEMBERS_SITE.id,
          mode,
          password,
        }),
      ).toMatchObject({ status: 200 });
    // `request` carries no cookies: an anonymous reader. Never retried, so
    // content shown once after closing fails the test.
    const load = async (path: string) => {
      const res = await request.get(path, { maxRedirects: 0 });
      const toLogin = (res.headers()['location'] ?? '').includes('/_login');
      return `${path} ${toLogin ? 'login' : res.status()}`;
    };

    // Members last: that is how the other tests expect the site.
    for (const mode of ['PASSWORD', 'MEMBERS']) {
      await setReadAccess('PUBLIC');
      // The second load comes from the cache.
      expect(await load('/basic-syntax')).toBe('/basic-syntax 200');
      expect(await load('/basic-syntax')).toBe('/basic-syntax 200');
      expect(await load('/basic-syntax.md')).not.toContain('login');

      await setReadAccess(
        mode,
        mode === 'PASSWORD' ? 'a-test-password' : undefined,
      );
      expect(await load('/basic-syntax'), mode).toBe('/basic-syntax login');
      expect(await load('/basic-syntax.md'), mode).toBe(
        '/basic-syntax.md login',
      );
      expect((await request.get(RAW)).status(), mode).toBe(401);
    }
  });
});
