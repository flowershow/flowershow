import { CLOUD, signInAs } from '../helpers/auth';
import { expect, test } from '../helpers/fixtures';
import {
  MEMBERS_CUSTOM_DOMAIN_SITE,
  MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL,
  MEMBERS_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
  MEMBERS_VIEWER,
  resetMembersSiteMembers,
} from '../helpers/seed';

// A members-only site on a live custom domain (private sites PR 2b). This
// project's baseURL is the custom domain; the subdomain is reached by its
// absolute URL. In order, in one worker, like the subdomain spec.
test.describe.configure({ mode: 'default' });

test.beforeEach(async () => {
  await resetMembersSiteMembers([MEMBERS_CUSTOM_DOMAIN_SITE.id]);
});

const customDomainHost = MEMBERS_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN;
const subdomainHost = new URL(MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL).host;
const RAW = `/api/raw/_domain/${customDomainHost}/basic-syntax.md`;

function siteCookie(cookies: Array<{ name: string }>) {
  // `__Host-fs_site_owner` over https, `fs_site_owner` in plain-http dev.
  return cookies.find((c) => /(^|-)fs_site_owner$/.test(c.name));
}

test('anonymous lands on /_login on the custom host without looping', async ({
  page,
}) => {
  // A redirect loop would throw ERR_TOO_MANY_REDIRECTS here.
  await page.goto('/');
  const url = new URL(page.url());
  expect(url.host).toBe(customDomainHost);
  expect(url.pathname).toBe('/_login');
  await expect(
    page.getByRole('heading', { name: 'This site is private' }),
  ).toBeVisible();

  // The subdomain sends anonymous readers to the same single sign-in page.
  await page.goto(`${MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL}/`);
  const fromSubdomain = new URL(page.url());
  expect(fromSubdomain.host).toBe(customDomainHost);
  expect(fromSubdomain.pathname).toBe('/_login');

  expect((await page.request.get(RAW)).status()).toBe(401);
});

test('a viewer signs in and reads on the live custom domain', async ({
  page,
  context,
}) => {
  await signInAs(context, MEMBERS_VIEWER);
  await page.goto('/_login');
  const href = await page
    .getByRole('link', { name: 'Sign in or sign up', exact: true })
    .getAttribute('href');
  expect(href).toMatch(/^\/_flowershow\/site\/signin\?return=/);
  await page.goto(href as string);

  // A code going to a custom domain always asks first, even for a member.
  expect(new URL(page.url()).host).toBe(new URL(CLOUD).host);
  await expect(
    page.getByRole('heading', { name: `Continue to ${customDomainHost}?` }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL((url) => url.host === customDomainHost);

  const url = new URL(page.url());
  expect(url.host).toBe(customDomainHost);
  expect(url.pathname).toBe('/');
  await expect(page.locator('#mdxpage')).toBeVisible();
  expect((await page.request.get('/basic-syntax.md')).status()).toBe(200);
  expect((await page.request.get(RAW)).status()).toBe(200);
});

test('a subdomain cookie reads on the subdomain and not on the custom domain', async ({
  page,
  context,
}) => {
  await signInAs(context, MEMBERS_VIEWER);
  // Return to a raw file: a page on the subdomain of a site whose custom
  // domain is live redirects to the custom domain. A member going to the
  // subdomain goes through without a confirm page.
  const res = await page.goto(
    `${MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL}/_flowershow/site/signin?return=%2Fbasic-syntax.md`,
  );
  expect(new URL(page.url()).host).toBe(subdomainHost);
  expect(res?.status()).toBe(200);
  expect(
    siteCookie(await context.cookies(MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL)),
  ).toBeDefined();
  expect(
    (
      await page.request.get(
        `${MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL}/basic-syntax.md`,
      )
    ).status(),
  ).toBe(200);

  // The cookie is host-only, and the server also checks its `host` claim:
  // replay the subdomain's cookie to the custom domain by hand (a browser
  // never would) and it is still refused.
  const cookie = siteCookie(
    await context.cookies(MEMBERS_CUSTOM_DOMAIN_SITE_BASE_URL),
  ) as { name: string; value: string };
  const headers = { cookie: `${cookie.name}=${cookie.value}` };
  const replayed = await page.request.get('/basic-syntax.md', {
    headers,
    maxRedirects: 0,
  });
  const status = replayed.status();
  if (status !== 401) {
    expect([302, 303, 307, 308]).toContain(status);
    const location = new URL(replayed.headers()['location'], replayed.url());
    expect(location.host).toBe(customDomainHost);
    expect(location.pathname).toBe('/_login');
  }
  expect((await page.request.get(RAW, { headers })).status()).toBe(401);

  // And in the browser the custom domain still asks the reader to sign in.
  await page.goto('/');
  const url = new URL(page.url());
  expect(url.host).toBe(customDomainHost);
  expect(url.pathname).toBe('/_login');
  await expect(
    page.getByRole('heading', { name: 'This site is private' }),
  ).toBeVisible();
  expect((await page.request.get(RAW)).status()).toBe(401);
});
