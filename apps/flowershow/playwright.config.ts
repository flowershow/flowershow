import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import {
  FREE_SITE_BASE_URL,
  LISTINGS_SITE_BASE_URL,
  MEMBERS_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
  MEMBERS_SITE_BASE_URL,
  PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN,
  PASSWORD_SITE_BASE_URL,
  PREMIUM_SITE_CUSTOM_DOMAIN,
  STATIC_MDX_SITE_BASE_URL,
} from './e2e/helpers/seed';

dotenv.config();

// The dashboard host (read after dotenv, unlike the seed constants).
const CLOUD = `http://${process.env.NEXT_PUBLIC_CLOUD_DOMAIN || 'cloud.flowershow.local:3000'}`;

export default defineConfig({
  testDir: './e2e/specs',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : 2,
  timeout: process.env.CI ? 60 * 1000 : 30 * 1000,
  expect: { timeout: process.env.CI ? 10 * 1000 : 5 * 1000 },
  reporter: process.env.CI
    ? [
        ['list'], // Shows each test as it runs in CI logs
        ['html'], // Still generates HTML report for artifacts
        ['github'], // Adds GitHub annotations
      ]
    : 'html',
  use: {
    trace: process.env.CI ? 'retain-on-failure' : 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testDir: './e2e',
      testMatch: 'setup.ts',
      // Not a project that depends on all others: `--shard` splits only projects
      // nothing depends on, so every shard would run the whole suite.
      teardown: 'teardown',
    },
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: FREE_SITE_BASE_URL,
        basePath: '',
      } as any,
      // The password-protection specs assert login redirects that only happen on
      // password-protected sites; they run under their own projects below.
      testIgnore: [
        '**/password-protection.spec.ts',
        '**/password-protection-custom-domain.spec.ts',
        // List blocks run against their own seeded site (the listings project).
        '**/listings*.spec.ts',
        // Its own site too (the static-mdx project).
        '**/static-mdx.spec.ts',
        // Site roles run on the dashboard host (the site-roles project).
        '**/site-roles.spec.ts',
        // Members-only sites run under their own projects below.
        '**/members-site.spec.ts',
        '**/members-site-custom-domain.spec.ts',
        // Opt-in docs screenshots run under their own project below.
        '**/docs-screenshots.spec.ts',
      ],
      dependencies: ['setup'],
    },
    {
      name: 'custom-domain',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://${PREMIUM_SITE_CUSTOM_DOMAIN}`,
        basePath: '',
      } as any,
      testMatch: [
        '**/links-and-embeds.spec.ts',
        '**/rss.spec.ts',
        // /llms.txt is routed per host: check the custom-domain rewrite too.
        '**/llms-txt.spec.ts',
        // Raw HTML is served only on the site's own host: exercise it on a
        // custom domain too (middleware rewrite + host check end to end).
        '**/html-page.spec.ts',
        // Custom head is a Premium feature: this is the seeded Premium site.
        '**/custom-head.spec.ts',
        // Page scripts (`scripts` frontmatter) are a Premium feature too.
        '**/page-scripts.spec.ts',
        // Custom footer (`_footer.html`) is also Premium-only.
        '**/custom-footer.spec.ts',
        // Custom navbar (`_navbar.html`) is Premium-only as well.
        '**/custom-navbar.spec.ts',
        '**/annotations.spec.ts',
        // Self-hosted fonts must resolve on custom domains too.
        '**/custom-fonts.spec.ts',
        // custom.css is a same-origin stylesheet on custom domains too.
        '**/custom-styles.spec.ts',
        '**/trpc-provider-props.spec.ts',
      ],
      dependencies: ['setup'],
    },
    {
      name: 'password-protection',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: PASSWORD_SITE_BASE_URL,
        basePath: '',
      } as any,
      testMatch: ['**/password-protection.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'password-custom-domain',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://${PASSWORD_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN}`,
        basePath: '',
      } as any,
      testMatch: ['**/password-protection-custom-domain.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'members-site',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: MEMBERS_SITE_BASE_URL,
        basePath: '',
      } as any,
      testMatch: ['**/members-site.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'members-custom-domain',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://${MEMBERS_CUSTOM_DOMAIN_SITE_CUSTOM_DOMAIN}`,
        basePath: '',
      } as any,
      testMatch: ['**/members-site-custom-domain.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'docs-screenshots',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: MEMBERS_SITE_BASE_URL,
        basePath: '',
      } as any,
      testMatch: ['**/docs-screenshots.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'listings',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: LISTINGS_SITE_BASE_URL,
        basePath: '',
      } as any,
      testMatch: ['**/listings*.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'static-mdx',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: STATIC_MDX_SITE_BASE_URL,
        basePath: '',
      } as any,
      testMatch: ['**/static-mdx.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'site-roles',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: CLOUD,
        basePath: '',
      } as any,
      testMatch: ['**/site-roles.spec.ts'],
      dependencies: ['setup'],
    },
    {
      name: 'teardown',
      testDir: './e2e',
      testMatch: 'teardown.ts',
    },
  ],
});
