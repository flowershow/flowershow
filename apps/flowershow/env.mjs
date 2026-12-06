import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';

export const env = createEnv({
  /**
   * Specify your server-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars.
   */
  server: {
    NEXTAUTH_URL: z.preprocess(
      // This makes Vercel deployments not fail if you don't set NEXTAUTH_URL
      // Since NextAuth.js automatically uses the VERCEL_URL if present.
      (str) => process.env.VERCEL_URL ?? str,
      // VERCEL_URL doesn't include `https` so it cant be validated as a URL
      process.env.VERCEL ? z.string() : z.string().url(),
    ),
    POSTGRES_PRISMA_URL: z.string().url(),
    POSTGRES_URL_NON_POOLING: z.string().url(),
    NEXTAUTH_SECRET:
      process.env.NODE_ENV === 'production'
        ? z.string()
        : z.string().optional(),
    AUTH_GITHUB_SECRET: z.string(),
    AUTH_GOOGLE_ID: z.string(),
    AUTH_GOOGLE_SECRET: z.string(),
    AUTH_BEARER_TOKEN: z.string().optional(),
    PROJECT_ID_VERCEL: z.string().optional(),
    TEAM_ID_VERCEL: z.string().optional(),
    VERCEL_URL: z.string().optional(),
    PORT: z.string().optional(),
    S3_ENDPOINT: z.string(),
    S3_ACCESS_KEY_ID: z.string(),
    S3_SECRET_ACCESS_KEY: z.string(),
    S3_BUCKET_NAME: z.string(),
    S3_REGION: z.string().default('auto'),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((val) => val === 'true'),
    GITHUB_APP_ID: z.string(),
    GITHUB_APP_SLUG: z.string(), // GitHub App URL slug (e.g., 'my-app-name')
    GITHUB_APP_CLIENT_ID: z.string(),
    GITHUB_APP_CLIENT_SECRET: z.string(),
    GITHUB_APP_WEBHOOK_SECRET: z.string(),
    GITHUB_APP_PRIVATE_KEY: z.string(),
    GITHUB_TOKEN_ENCRYPTION_KEY: z.string(),
    GTM_ID: z.string(),
    BREVO_API_KEY: z.string(),
    BREVO_CONTACT_LISTID: z.string(),
    TURNSTILE_SECRET_KEY: z.string(),
    STRIPE_SECRET_KEY: z.string(),
    STRIPE_WEBHOOK_SECRET: z.string(),
    // Stripe coupon IDs for multi-site bundle discount tiers (duration:
    // forever). The discount percentage lives in the coupon in Stripe, not in
    // code. Optional: if a tier's coupon is unset, that tier falls back to
    // full price.
    STRIPE_BUNDLE_COUPON_A: z.string().optional(),
    STRIPE_BUNDLE_COUPON_B: z.string().optional(),
    RESEND_API_KEY: z.string(),
    DISCORD_PREMIUM_INVITE_URL: z.string().url(),
    E2E_GH_USERNAME: z.string().optional(),
    E2E_GH_PASSWORD: z.string().optional(),
    TYPESENSE_ADMIN_API_KEY: z.string(),
    TYPESENSE_SEARCH_API_KEY: z.string().optional(),
    CLOUDFLARE_API_TOKEN: z.string().optional(),
    SITE_ACCESS_JWT_SECRET: z.string(),
    ANONYMOUS_JWT_SECRET: z.string(),
    ANON_IP_HASH_SECRET: z.string().optional(),
    ANON_PUBLISH_DISABLED: z.string().optional(),
    MCP_ANON_HOURLY_LIMIT: z.string().optional(),
    // MCP OAuth (flowershow-3fr): 'true' serves the authorization server
    // (/.well-known/oauth-*, /oauth/*). Off by default until the signed-in
    // MCP endpoint ships, so no client discovers a half-built flow.
    MCP_OAUTH_ENABLED: z.enum(['true', 'false']).optional(),
    // Password sign-in for the one app-review account (lib/review-login.ts).
    // Off unless 'true'; the email and hash must both be set too. Make the
    // hash with `scripts/seed-review-account.ts hash`.
    REVIEW_LOGIN_ENABLED: z.enum(['true', 'false']).optional(),
    REVIEW_LOGIN_EMAIL: z.string().email().optional(),
    // Same format as REVIEW_PASSWORD_HASH_PATTERN in lib/review-password.ts.
    REVIEW_LOGIN_PASSWORD_HASH: z
      .string()
      .regex(/^scrypt:[A-Za-z0-9_-]{22,}:[A-Za-z0-9_-]{86}$/)
      .optional(),
    // Domain-verification token from OpenAI's plugin portal, served at
    // /.well-known/openai-apps-challenge on the home domain.
    OPENAI_APPS_CHALLENGE: z.string().optional(),
    CF_WORKER_URL: z.string(),
    CF_WORKER_SECRET: z.string(),
    INTERNAL_API_SECRET: z.string().optional(),
    UMAMI_API_KEY: z.string().optional(),
    SOCIAL_CARDS_ENABLED: z.enum(['true', 'false']).optional(),
  },

  /**
   * Specify your client-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars. To expose them to the client, prefix them with
   * `NEXT_PUBLIC_`.
   */
  client: {
    NEXT_PUBLIC_AUTH_GITHUB_ID: z.string(),
    NEXT_PUBLIC_ROOT_DOMAIN: z.string(),
    NEXT_PUBLIC_SITE_DOMAIN: z.string(),
    NEXT_PUBLIC_CLOUD_DOMAIN: z.string(),
    NEXT_PUBLIC_HOME_DOMAIN: z.string(),
    NEXT_PUBLIC_VERCEL_DEPLOYMENT_SUFFIX: z.string(),
    NEXT_PUBLIC_VERCEL_ENV: z.string().optional(),
    NEXT_PUBLIC_DNS_DOMAIN: z.string(),
    NEXT_PUBLIC_S3_BUCKET_DOMAIN: z.string(),
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string(),
    NEXT_PUBLIC_TYPESENSE_HOST: z.string(),
    NEXT_PUBLIC_TYPESENSE_PORT: z.string(),
    NEXT_PUBLIC_TYPESENSE_PROTOCOL: z.string(),
    NEXT_PUBLIC_POSTHOG_KEY: z.string(),
    NEXT_PUBLIC_POSTHOG_HOST: z.string(),
    NEXT_PUBLIC_POSTHOG_FEEDBACK_SURVEY_ID: z.string().optional(),
    NEXT_PUBLIC_STRIPE_PREMIUM_MONTHLY_PRICE_ID: z.string(),
    NEXT_PUBLIC_STRIPE_PREMIUM_YEARLY_PRICE_ID: z.string(),
  },

  /**
   * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
   * middlewares) or client-side so we need to destruct manually.
   */
  runtimeEnv: {
    NEXTAUTH_URL: process.env.NEXTAUTH_URL,
    NEXT_PUBLIC_ROOT_DOMAIN: process.env.NEXT_PUBLIC_ROOT_DOMAIN,
    NEXT_PUBLIC_SITE_DOMAIN: process.env.NEXT_PUBLIC_SITE_DOMAIN,
    NEXT_PUBLIC_CLOUD_DOMAIN: process.env.NEXT_PUBLIC_CLOUD_DOMAIN,
    NEXT_PUBLIC_HOME_DOMAIN: process.env.NEXT_PUBLIC_HOME_DOMAIN,
    NEXT_PUBLIC_VERCEL_DEPLOYMENT_SUFFIX:
      process.env.NEXT_PUBLIC_VERCEL_DEPLOYMENT_SUFFIX,
    NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
    POSTGRES_PRISMA_URL: process.env.POSTGRES_PRISMA_URL,
    POSTGRES_URL_NON_POOLING: process.env.POSTGRES_URL_NON_POOLING,
    NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
    NEXT_PUBLIC_AUTH_GITHUB_ID: process.env.NEXT_PUBLIC_AUTH_GITHUB_ID,
    AUTH_GITHUB_SECRET: process.env.AUTH_GITHUB_SECRET,
    AUTH_GOOGLE_ID: process.env.AUTH_GOOGLE_ID,
    AUTH_GOOGLE_SECRET: process.env.AUTH_GOOGLE_SECRET,
    AUTH_BEARER_TOKEN: process.env.AUTH_BEARER_TOKEN,
    PROJECT_ID_VERCEL: process.env.PROJECT_ID_VERCEL,
    TEAM_ID_VERCEL: process.env.TEAM_ID_VERCEL,
    VERCEL_URL: process.env.VERCEL_URL,
    PORT: process.env.PORT,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_BUCKET_NAME: process.env.S3_BUCKET_NAME,
    S3_REGION: process.env.S3_REGION,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
    NEXT_PUBLIC_S3_BUCKET_DOMAIN: process.env.NEXT_PUBLIC_S3_BUCKET_DOMAIN,
    NEXT_PUBLIC_DNS_DOMAIN: process.env.NEXT_PUBLIC_DNS_DOMAIN,
    GITHUB_APP_ID: process.env.GITHUB_APP_ID,
    GITHUB_APP_SLUG: process.env.GITHUB_APP_SLUG,
    GITHUB_APP_CLIENT_ID: process.env.GITHUB_APP_CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: process.env.GITHUB_APP_CLIENT_SECRET,
    GITHUB_APP_WEBHOOK_SECRET: process.env.GITHUB_APP_WEBHOOK_SECRET,
    GITHUB_APP_PRIVATE_KEY: process.env.GITHUB_APP_PRIVATE_KEY,
    GITHUB_TOKEN_ENCRYPTION_KEY: process.env.GITHUB_TOKEN_ENCRYPTION_KEY,
    GTM_ID: process.env.GTM_ID,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    BREVO_CONTACT_LISTID: process.env.BREVO_CONTACT_LISTID,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    STRIPE_BUNDLE_COUPON_A: process.env.STRIPE_BUNDLE_COUPON_A,
    STRIPE_BUNDLE_COUPON_B: process.env.STRIPE_BUNDLE_COUPON_B,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    DISCORD_PREMIUM_INVITE_URL: process.env.DISCORD_PREMIUM_INVITE_URL,
    NEXT_PUBLIC_STRIPE_PREMIUM_MONTHLY_PRICE_ID:
      process.env.NEXT_PUBLIC_STRIPE_PREMIUM_MONTHLY_PRICE_ID,
    NEXT_PUBLIC_STRIPE_PREMIUM_YEARLY_PRICE_ID:
      process.env.NEXT_PUBLIC_STRIPE_PREMIUM_YEARLY_PRICE_ID,
    E2E_GH_USERNAME: process.env.E2E_GH_USERNAME,
    E2E_GH_PASSWORD: process.env.E2E_GH_PASSWORD,
    TYPESENSE_ADMIN_API_KEY: process.env.TYPESENSE_ADMIN_API_KEY,
    TYPESENSE_SEARCH_API_KEY: process.env.TYPESENSE_SEARCH_API_KEY,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    NEXT_PUBLIC_TYPESENSE_HOST: process.env.NEXT_PUBLIC_TYPESENSE_HOST,
    NEXT_PUBLIC_TYPESENSE_PORT: process.env.NEXT_PUBLIC_TYPESENSE_PORT,
    NEXT_PUBLIC_TYPESENSE_PROTOCOL: process.env.NEXT_PUBLIC_TYPESENSE_PROTOCOL,
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    NEXT_PUBLIC_POSTHOG_FEEDBACK_SURVEY_ID:
      process.env.NEXT_PUBLIC_POSTHOG_FEEDBACK_SURVEY_ID,
    SITE_ACCESS_JWT_SECRET: process.env.SITE_ACCESS_JWT_SECRET,
    ANONYMOUS_JWT_SECRET: process.env.ANONYMOUS_JWT_SECRET,
    ANON_IP_HASH_SECRET: process.env.ANON_IP_HASH_SECRET,
    ANON_PUBLISH_DISABLED: process.env.ANON_PUBLISH_DISABLED,
    MCP_ANON_HOURLY_LIMIT: process.env.MCP_ANON_HOURLY_LIMIT,
    MCP_OAUTH_ENABLED: process.env.MCP_OAUTH_ENABLED,
    REVIEW_LOGIN_ENABLED: process.env.REVIEW_LOGIN_ENABLED,
    REVIEW_LOGIN_EMAIL: process.env.REVIEW_LOGIN_EMAIL,
    REVIEW_LOGIN_PASSWORD_HASH: process.env.REVIEW_LOGIN_PASSWORD_HASH,
    OPENAI_APPS_CHALLENGE: process.env.OPENAI_APPS_CHALLENGE,
    CF_WORKER_URL: process.env.CF_WORKER_URL,
    CF_WORKER_SECRET: process.env.CF_WORKER_SECRET,
    INTERNAL_API_SECRET: process.env.INTERNAL_API_SECRET,
    UMAMI_API_KEY: process.env.UMAMI_API_KEY,
    SOCIAL_CARDS_ENABLED: process.env.SOCIAL_CARDS_ENABLED,
  },
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  emptyStringAsUndefined: true,
});
