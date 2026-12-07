// Opt-in real-UI screenshots for the docs and changelog (private sites and
// roles): the dashboard Who can read control, the Members tab and the sign-in
// page of a members-only site. Skipped unless DOCS_SCREENSHOTS is set; CI runs
// it only from a manual workflow_dispatch with docs_screenshots: true.
import type { Page } from '@playwright/test';
import { CLOUD, signInAs } from '../helpers/auth';
import { expect, test } from '../helpers/fixtures';
import {
  MEMBERS_SITE,
  resetMembersSiteMembers,
  TEST_USER,
} from '../helpers/seed';

test.skip(!process.env.DOCS_SCREENSHOTS, 'set DOCS_SCREENSHOTS=1 to capture');
test.use({ viewport: { width: 1440, height: 900 } });

const OUT = 'test-results/docs-screenshots';
const SITE_PATH = `${CLOUD}/site/${MEMBERS_SITE.id}`;

test.beforeEach(async ({ page }) => {
  await resetMembersSiteMembers([MEMBERS_SITE.id]);
  // Keep the cookie banner out of shots (decline stored before load) and hide
  // the Next dev indicator.
  await page.addInitScript(() => {
    const hide = () => {
      if (document.head) {
        const style = document.createElement('style');
        style.textContent = 'nextjs-portal{display:none!important}';
        document.head.appendChild(style);
      }
    };
    document.addEventListener('DOMContentLoaded', hide);
  });
});

async function declineCookies(page: Page) {
  const no = page.getByRole('button', { name: 'No thanks' });
  // The banner appears after hydration: wait for it, then decline.
  await no.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
  if (await no.isVisible()) await no.click();
  await expect(no).toBeHidden();
}

test('who-can-read', async ({ page, context }) => {
  await signInAs(context, TEST_USER);
  await page.goto(`${SITE_PATH}/settings`);
  const section = page.locator('form').filter({
    has: page.getByText('Who can read', { exact: true }),
  });
  await expect(
    section.getByRole('radio', { name: 'Only invited people' }),
  ).toBeChecked();
  await section.scrollIntoViewIfNeeded();
  await page.waitForLoadState('networkidle');
  const box = (await section.boundingBox())!;
  const scrollY = await page.evaluate(() => window.scrollY);
  const pad = 24;
  await page.screenshot({
    path: `${OUT}/who-can-read.png`,
    fullPage: true,
    clip: {
      x: Math.max(0, box.x - pad),
      y: Math.max(0, box.y + scrollY - pad),
      width: box.width + 2 * pad,
      height: box.height + 2 * pad,
    },
  });
});

test('members-role-picker', async ({ page, context }) => {
  await signInAs(context, TEST_USER);
  await page.goto(`${SITE_PATH}/members`);
  await expect(page.getByText('Invite someone')).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: /^Role for / }).first(),
  ).toBeVisible();
  await declineCookies(page);
  // The site switcher and the Published line load after the page.
  await expect(page.getByText('Loading...')).toHaveCount(0);
  await expect(page.getByText(/^Published /)).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT}/members-role-picker.png` });
});

test('private-site-signin', async ({ page }) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'This site is private' }),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${OUT}/private-site-signin.png` });
});
