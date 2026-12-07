/**
 * Buy an account plan as a seeded test-env user through real Stripe Checkout
 * (test mode), then wait for the billing page to show the plan. Checks the
 * whole path: checkout session, payment, webhook, plan reconcile.
 *
 * USAGE (from apps/flowershow, with `pnpm dev` running on a Stripe test key
 * and `stripe listen --forward-to localhost:3000/api/stripe/webhook`):
 *   npx tsx --env-file=.env scripts/test-env/login.ts te-buyer
 *   npx tsx scripts/test-env/checkout.ts te-buyer Ultra
 *   # -> test-results/test-env/checkout-*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';

// Same as browse.ts (importing it would run its main).
const CLOUD_ORIGIN = 'http://cloud.flowershow.local:3000';
const HOST_RULES = '--host-resolver-rules=MAP *.flowershow.local 127.0.0.1';
const OUT_DIR = path.join('test-results', 'test-env');

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(OUT_DIR, `checkout-${name}.png`),
    fullPage: true,
  });
}

async function main() {
  const [username, plan = 'Ultra'] = process.argv.slice(2);
  if (!username)
    throw new Error('Usage: checkout.ts <username> [Unlimited|Ultra]');
  const state = path.join(OUT_DIR, 'auth', `${username}.json`);
  if (!fs.existsSync(state)) {
    throw new Error(`No ${state}; run login.ts ${username} first.`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const browser = await chromium.launch({ args: [HOST_RULES] });
  try {
    const page = await browser.newPage({ storageState: state });
    await page.goto(`${CLOUD_ORIGIN}/settings/billing`, {
      waitUntil: 'networkidle',
      timeout: 120_000,
    });
    await page
      .getByRole('button', { name: 'No thanks' })
      .click({ timeout: 3_000 })
      .catch(() => {});
    await page.getByRole('button', { name: `Choose ${plan}` }).click();

    await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
    // Stripe's page never goes network-idle; wait for its form instead. The
    // card fields may sit in an iframe, so look in every frame.
    const field = async (placeholder: RegExp) => {
      for (let i = 0; i < 60; i++) {
        for (const frame of page.frames()) {
          const loc = frame.getByPlaceholder(placeholder).first();
          if (await loc.isVisible().catch(() => false)) return loc;
        }
        await page.waitForTimeout(1_000);
      }
      throw new Error(`No field ${placeholder} on Stripe Checkout`);
    };
    // Adaptive pricing offers the local currency first; pay in USD.
    await page
      .getByRole('button', { name: 'USD' })
      .click({ timeout: 5_000 })
      .catch(() => {});
    await (await field(/card number/i)).fill('4242 4242 4242 4242');
    await (await field(/MM \/ YY/i)).fill('12 / 34');
    await (await field(/security code|CVC/i)).fill('123');
    await (await field(/first and last name|full name/i)).fill('Test Buyer');
    await shot(page, 'stripe');
    const submit = async () => {
      for (const frame of page.frames()) {
        const button = frame.getByRole('button', {
          name: /^(Pay and )?subscribe$/i,
        });
        if (await button.isVisible().catch(() => false)) {
          return button.click();
        }
      }
      throw new Error('No submit button on Stripe Checkout');
    };
    await submit();

    await page.waitForURL(/flowershow\.local/, { timeout: 90_000 });
    // The page refreshes itself until the webhook has landed.
    await page
      .getByText(new RegExp(`^${plan}: all`, 'i'))
      .first()
      .waitFor({ timeout: 60_000 });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(5_000);
    await shot(page, 'after');
    fs.writeFileSync(
      path.join(OUT_DIR, 'checkout-after.txt'),
      await page.locator('body').innerText(),
    );
    console.log(`returned to ${page.url()}`);
  } catch (error) {
    const page = browser.contexts()[0]?.pages()[0];
    if (page) {
      await shot(page, 'error');
      fs.writeFileSync(
        path.join(OUT_DIR, 'checkout-error.txt'),
        `${page.url()}\n\n${await page.locator('body').innerText()}`,
      );
    }
    throw error;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
