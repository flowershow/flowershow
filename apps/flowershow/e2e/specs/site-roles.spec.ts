import type { Page } from '@playwright/test';
import { CLOUD, signInAs } from '../helpers/auth';
import { expect, test } from '../helpers/fixtures';
import {
  getPrisma,
  resetRolesSiteMembers,
  ROLES_ADMIN,
  ROLES_ADMIN_2,
  ROLES_EDITOR,
  ROLES_SITE,
  TEST_USER,
} from '../helpers/seed';
import { trpcMutation } from '../helpers/trpc';

// Site roles (private sites PR 1): editors publish, see History and moderate
// annotations; admins also manage settings and members, but cannot touch other
// admins or owner-only settings; only the owner demotes an admin. Mostly
// asserted at the API and in the database; the UI checks use role/name or id
// selectors.

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  await resetRolesSiteMembers();
});

const SITE_PATH = `${CLOUD}/site/${ROLES_SITE.id}`;

const refused = (res: { status: number; code?: string }) => {
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(['FORBIDDEN', 'NOT_FOUND']).toContain(res.code);
};

const memberRole = async (userId: string) =>
  (
    await getPrisma().siteMember.findUnique({
      where: { siteId_userId: { siteId: ROLES_SITE.id, userId } },
    })
  )?.role;

/** The site's tab bar: the `nav` holding the History tab. */
const siteTabs = (page: Page) =>
  page
    .getByRole('navigation')
    .filter({ has: page.getByRole('link', { name: 'History', exact: true }) });

const roleSelect = (page: Page, username: string) =>
  page.getByRole('combobox', { name: `Role for ${username}`, exact: true });

test.describe('as an editor', () => {
  test.beforeEach(async ({ context }) => {
    await signInAs(context, ROLES_EDITOR);
  });

  test('sees History and Annotations, not Settings or Members', async ({
    page,
  }) => {
    await page.goto(`${SITE_PATH}/history`);
    const tabs = siteTabs(page);
    await expect(
      tabs.getByRole('link', { name: 'History', exact: true }),
    ).toBeVisible();
    await expect(
      tabs.getByRole('link', { name: /^Annotations/ }),
    ).toBeVisible();
    await expect(
      tabs.getByRole('link', { name: 'Settings', exact: true }),
    ).toHaveCount(0);
    await expect(
      tabs.getByRole('link', { name: 'Members', exact: true }),
    ).toHaveCount(0);
    for (const tab of ['settings', 'members', 'analytics']) {
      await expect(
        page.locator(`a[href="/site/${ROLES_SITE.id}/${tab}"]`),
      ).toHaveCount(0);
    }
  });

  test('settings, members and analytics pages are not found', async ({
    page,
  }) => {
    for (const tab of ['settings', 'members', 'analytics']) {
      await page.goto(`${SITE_PATH}/${tab}`);
      await expect(page.getByText(/not found|404/i).first()).toBeVisible();
      await expect(siteTabs(page)).toHaveCount(0);
    }
  });

  test('cannot invite, change roles, remove or change settings through the API', async ({
    page,
  }) => {
    refused(
      await trpcMutation(page, 'siteMember.invite', {
        siteId: ROLES_SITE.id,
        email: 'new@example.com',
        role: 'EDITOR',
      }),
    );
    refused(
      await trpcMutation(page, 'siteMember.setRole', {
        siteId: ROLES_SITE.id,
        userId: ROLES_EDITOR.id,
        role: 'ADMIN',
      }),
    );
    refused(
      await trpcMutation(page, 'siteMember.remove', {
        siteId: ROLES_SITE.id,
        userId: ROLES_ADMIN.id,
      }),
    );
    refused(
      await trpcMutation(page, 'site.update', {
        id: ROLES_SITE.id,
        key: 'enableSearch',
        value: 'true',
      }),
    );
    expect(await memberRole(ROLES_EDITOR.id)).toBe('EDITOR');
    expect(await memberRole(ROLES_ADMIN.id)).toBe('ADMIN');
    expect(
      await getPrisma().siteInvite.count({ where: { siteId: ROLES_SITE.id } }),
    ).toBe(0);
    expect(
      (await getPrisma().site.findUnique({ where: { id: ROLES_SITE.id } }))
        ?.enableSearch,
    ).not.toBe(true);
  });

  test('cannot change annotation settings over REST with the session cookie', async ({
    page,
  }) => {
    const res = await page.request.patch(
      `${CLOUD}/api/sites/id/${ROLES_SITE.id}/annotations/settings`,
      { data: { annotations: false } },
    );
    expect([401, 403]).toContain(res.status());
    expect(
      (await getPrisma().site.findUnique({ where: { id: ROLES_SITE.id } }))
        ?.configJson,
    ).toMatchObject({ annotations: true });
  });
});

test.describe('as an admin', () => {
  test.beforeEach(async ({ context }) => {
    await signInAs(context, ROLES_ADMIN);
  });

  test('sees role dropdowns for editors only', async ({ page }) => {
    await page.goto(`${SITE_PATH}/members`);
    await expect(roleSelect(page, ROLES_EDITOR.username)).toBeVisible();
    await expect(page.getByText(ROLES_ADMIN_2.username).first()).toBeVisible();
    await expect(roleSelect(page, ROLES_ADMIN_2.username)).toHaveCount(0);
    await expect(roleSelect(page, ROLES_ADMIN.username)).toHaveCount(0);
  });

  test('promotes an editor to admin from the dropdown', async ({ page }) => {
    await page.goto(`${SITE_PATH}/members`);
    await roleSelect(page, ROLES_EDITOR.username).selectOption('ADMIN');
    await expect(page.getByText('Role changed').first()).toBeVisible();
    await expect.poll(() => memberRole(ROLES_EDITOR.id)).toBe('ADMIN');
  });

  test('admin calls that must be refused', async ({ page }) => {
    expect(
      (
        await trpcMutation(page, 'siteMember.setRole', {
          siteId: ROLES_SITE.id,
          userId: ROLES_ADMIN_2.id,
          role: 'EDITOR',
        })
      ).code,
    ).toBe('FORBIDDEN');
    expect(
      (
        await trpcMutation(page, 'siteMember.remove', {
          siteId: ROLES_SITE.id,
          userId: ROLES_ADMIN_2.id,
        })
      ).code,
    ).toBe('FORBIDDEN');
    refused(
      await trpcMutation(page, 'site.update', {
        id: ROLES_SITE.id,
        key: 'customDomain',
        value: 'evil.example.com',
      }),
    );
    refused(await trpcMutation(page, 'site.delete', { id: ROLES_SITE.id }));
    expect(await memberRole(ROLES_ADMIN_2.id)).toBe('ADMIN');
    const site = await getPrisma().site.findUnique({
      where: { id: ROLES_SITE.id },
    });
    expect(site).not.toBeNull();
    expect(site?.customDomain).toBeNull();
  });

  test('settings has no Billing, Danger Zone, GitHub or Custom Domain', async ({
    page,
  }) => {
    await page.goto(`${SITE_PATH}/settings`);
    // Wait for the page itself before asserting what is absent.
    await expect(page.locator('#access')).toBeVisible();
    await expect(page.locator('#general')).toBeVisible();
    await expect(page.locator('#billing')).toHaveCount(0);
    await expect(page.locator('#danger')).toHaveCount(0);
    await expect(page.locator('#github')).toHaveCount(0);
    await expect(page.locator('input[name="customDomain"]')).toHaveCount(0);
    await expect(page.getByText('Custom Domain', { exact: true })).toHaveCount(
      0,
    );
  });
});

test.describe('as the owner', () => {
  test.beforeEach(async ({ context }) => {
    await signInAs(context, TEST_USER);
  });

  test('demotes an admin to editor', async ({ page }) => {
    await page.goto(`${SITE_PATH}/members`);
    await roleSelect(page, ROLES_ADMIN_2.username).selectOption('EDITOR');
    await expect(page.getByText('Role changed').first()).toBeVisible();
    await expect.poll(() => memberRole(ROLES_ADMIN_2.id)).toBe('EDITOR');
  });
});
