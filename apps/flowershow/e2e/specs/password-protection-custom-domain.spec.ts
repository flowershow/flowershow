import type { Page } from '@playwright/test';
import { CLOUD, signInAs } from '../helpers/auth';
import { expect, test } from '../helpers/fixtures';
import {
  getPrisma,
  PASSWORD_CUSTOM_DOMAIN_SITE,
  PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL,
  PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
  ROLES_ADMIN_2,
  ROLES_EDITOR,
  resetPasswordSiteMembers,
} from '../helpers/seed';

// In order, in one worker: the signed-in tests reset and read the site's
// `customDomainLiveAt` and members, which other tests here change too (any
// `/_login` on the custom domain marks the domain live).
test.describe.configure({ mode: 'default' });

const SIGNIN_LINK = { name: 'Sign in or sign up', exact: true } as const;

/**
 * Sign in to the site on the custom domain the way a reader does: open the
 * password page, follow its **Sign in** link to cloud authorize, which asks
 * before a code goes to a custom domain, then **Continue** back to this
 * host's callback and `return`. On the custom domain, the password page is
 * also what marks the domain live, which authorize needs before it sends a
 * code back there.
 */
async function signInThroughPasswordPage(page: Page) {
  await page.goto('/_login');
  const href = await page.getByRole('link', SIGNIN_LINK).getAttribute('href');
  expect(href).toMatch(/^\/_flowershow\/site\/signin\?return=/);
  await page.goto(href as string);
  expect(new URL(page.url()).host).toBe(new URL(CLOUD).host);
  await expect(
    page.getByRole('heading', {
      name: `Continue to ${PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN}?`,
    }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(
    (url) => url.host === PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
  );
}

function siteCookie(cookies: Array<{ name: string }>) {
  // `__Host-fs_site_owner` over https, `fs_site_owner` in plain-http dev.
  return cookies.find((c) => /(^|-)fs_site_owner$/.test(c.name));
}

// Regression tests for the custom-domain login redirect loop fixed in 04b2128c.
//
// A password-protected site that ALSO has a custom domain used to bounce between
// the custom domain and the subdomain until the browser gave up with
// ERR_TOO_MANY_REDIRECTS. The cause: the middleware's canonical-host helper
// (getSiteUrl) fell back to the subdomain while getSite / the site-access cookie
// treated the custom domain as canonical, so the login redirect never settled on
// one host. The fix makes the custom domain canonical whenever one is set.
//
// If the loop regresses, `page.goto` below throws ERR_TOO_MANY_REDIRECTS and the
// test fails; on success the visitor lands on a single `/_login` on ONE host.
//
// This project's baseURL is the custom domain, so bare paths hit the custom
// domain; the subdomain is targeted via its absolute URL.
test.describe('Password-protected site with a custom domain', () => {
  test('custom domain redirects to login on the same host without looping', async ({
    page,
  }) => {
    await page.goto('/');

    const url = new URL(page.url());
    expect(url.host).toBe(PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN);
    expect(url.pathname).toBe('/_login');
    await expect(page.locator('body')).toBeVisible();
  });

  test('subdomain redirects to the custom-domain login without looping', async ({
    page,
  }) => {
    await page.goto(`${PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL}/`);

    // The custom domain is canonical, so the login must settle there — not
    // bounce back to the subdomain.
    const url = new URL(page.url());
    expect(url.host).toBe(PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN);
    expect(url.pathname).toBe('/_login');
    await expect(page.locator('body')).toBeVisible();
  });

  test('non-image raw file on the custom domain redirects to login without looping', async ({
    page,
  }) => {
    await page.goto('/basic-syntax.md');

    const url = new URL(page.url());
    expect(url.host).toBe(PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN);
    expect(url.pathname).toBe('/_login');
  });

  test('restricted image on the custom domain: anonymous redirected to login', async ({
    page,
  }) => {
    const res = await page.request.get('/assets/image.jpg', {
      maxRedirects: 0,
    });
    expect(res.status()).toBe(307);
    expect(res.headers()['location']).toContain('/_login');
  });

  test('direct API image call on the custom domain returns 401 without the cookie', async ({
    page,
    baseURL,
  }) => {
    const res = await page.request.get(
      `${baseURL}/api/raw/_domain/${PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN}/assets/image.jpg`,
    );
    expect(res.status()).toBe(401);
  });

  test('custom.css on the custom domain is behind the login', async ({
    page,
  }) => {
    await page.goto('/custom.css');

    const url = new URL(page.url());
    expect(url.host).toBe(PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN);
    expect(url.pathname).toBe('/_login');
  });
});

// Signing in with a Flowershow account instead of the password (private sites
// PR 2a). The handshake runs for real: site host -> cloud authorize -> back to
// the host where it started. ROLES_EDITOR is an editor of this site;
// ROLES_ADMIN_2 is signed in but not a member.
test.describe('signed-in members', () => {
  const customDomainHost = PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN;
  const subdomainHost = new URL(PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL).host;

  test.beforeEach(async () => {
    await resetPasswordSiteMembers();
  });

  async function customDomainLiveAt() {
    const site = await getPrisma().site.findUnique({
      where: { id: PASSWORD_CUSTOM_DOMAIN_SITE.id },
      select: { customDomainLiveAt: true },
    });
    return site?.customDomainLiveAt ?? null;
  }

  test('an editor signs in on a custom domain that is not yet live and reads without the password', async ({
    page,
    context,
  }) => {
    // A domain added while the site was restricted: nothing has reached the
    // site through it yet.
    await getPrisma().site.update({
      where: { id: PASSWORD_CUSTOM_DOMAIN_SITE.id },
      data: { customDomainLiveAt: null },
    });
    await signInAs(context, ROLES_EDITOR);

    // Not live: authorize never sends a code to it (its DNS may point
    // anywhere); the callback would go to the subdomain instead.
    const signin = await page.request.get(
      '/_flowershow/site/signin?return=%2F',
      { maxRedirects: 0 },
    );
    expect(signin.status()).toBe(302);
    const authorize = await page.request.get(signin.headers()['location'], {
      maxRedirects: 0,
    });
    expect(authorize.status()).toBe(302);
    expect(new URL(authorize.headers()['location']).host).toBe(subdomainHost);

    // A reader's first request through the domain is the password page, and
    // that marks the domain live.
    await page.goto('/');
    expect(new URL(page.url()).pathname).toBe('/_login');
    expect(await customDomainLiveAt()).not.toBeNull();

    // Now **Sign in** comes back here, not to the subdomain.
    await signInThroughPasswordPage(page);
    const url = new URL(page.url());
    expect(url.host).toBe(customDomainHost);
    expect(url.pathname).toBe('/');
    expect((await page.request.get('/basic-syntax.md')).status()).toBe(200);
  });

  test('a subdomain cookie reads on the subdomain and not on the custom domain', async ({
    page,
    context,
  }) => {
    await signInAs(context, ROLES_EDITOR);
    // Return to a raw file: a page on the subdomain of a site whose custom
    // domain is live redirects to the custom domain.
    const res = await page.goto(
      `${PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL}/_flowershow/site/signin?return=%2Fbasic-syntax.md`,
    );
    expect(new URL(page.url()).host).toBe(subdomainHost);
    expect(res?.status()).toBe(200);
    expect(
      siteCookie(await context.cookies(PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL)),
    ).toBeDefined();
    expect(
      (
        await page.request.get(
          `${PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL}/basic-syntax.md`,
        )
      ).status(),
    ).toBe(200);

    // The server binds the cookie to its host: the same value, sent
    // explicitly to the custom domain, opens nothing there.
    const cookie = siteCookie(
      await context.cookies(PASSWORD_CUSTOM_DOMAIN_SITE_BASE_URL),
    ) as { name: string; value: string };
    // (This project's baseURL is the custom domain.)
    const replayed = await page.request.get('/basic-syntax.md', {
      headers: { cookie: `${cookie.name}=${cookie.value}` },
      maxRedirects: 0,
    });
    const status = replayed.status();
    if (status !== 401) {
      expect([302, 303, 307, 308]).toContain(status);
      const location = new URL(replayed.headers()['location'], replayed.url());
      expect(location.host).toBe(customDomainHost);
      expect(location.pathname).toBe('/_login');
    }

    // And in the browser the custom domain still asks for a password.
    await page.goto('/');
    const url = new URL(page.url());
    expect(url.host).toBe(customDomainHost);
    expect(url.pathname).toBe('/_login');
  });

  test('is locked out on the next request after removal', async ({
    page,
    context,
  }) => {
    await signInAs(context, ROLES_EDITOR);
    await signInThroughPasswordPage(page);
    expect(new URL(page.url()).pathname).toBe('/');

    await getPrisma().siteMember.delete({
      where: {
        siteId_userId: {
          siteId: PASSWORD_CUSTOM_DOMAIN_SITE.id,
          userId: ROLES_EDITOR.id,
        },
      },
    });

    // Same cookie, no role: the role is derived per request, never stored.
    await page.goto('/');
    expect(new URL(page.url()).pathname).toBe('/_login');
    expect(
      (
        await page.request.get(
          `/api/raw/_domain/${customDomainHost}/basic-syntax.md`,
        )
      ).status(),
    ).toBe(401);
  });

  test('a signed-in non-member gets a cookie, no access, and is told so', async ({
    page,
    context,
  }) => {
    await signInAs(context, ROLES_ADMIN_2);
    await signInThroughPasswordPage(page);

    // The handshake completed and set the identity cookie on this host ...
    expect(
      siteCookie(await context.cookies(`http://${customDomainHost}`)),
    ).toBeDefined();
    // ... but the account cannot read the site: back on the password page.
    const url = new URL(page.url());
    expect(url.host).toBe(customDomainHost);
    expect(url.pathname).toBe('/_login');
    await expect(
      page.getByText(
        "You're signed in, but this account doesn't have access to this site. Ask the person who runs it.",
      ),
    ).toBeVisible();
    // Never the account's email on a site host: the site's own HTML shares this origin.
    await expect(page.getByText(ROLES_ADMIN_2.email)).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Use a different account' }),
    ).toBeVisible();
    await expect(page.getByRole('link', SIGNIN_LINK)).toHaveCount(0);
    expect(
      (
        await page.request.get(
          `/api/raw/_domain/${customDomainHost}/basic-syntax.md`,
        )
      ).status(),
    ).toBe(401);
  });

  test('the password page offers Sign in with a safe return', async ({
    page,
  }) => {
    await page.goto('/_login?returnTo=https%3A%2F%2Fevil.example%2F');
    await expect(page.getByRole('link', SIGNIN_LINK)).toHaveAttribute(
      'href',
      /^\/_flowershow\/site\/signin\?return=%2F$/,
    );
  });
});
