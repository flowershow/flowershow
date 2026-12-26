// @ts-check
import { env } from './env.mjs';

// Editing this file invalidates Next's webpack build cache (it is a build
// dependency). Vercel restores that cache, and after the flat-ui pnpm patch
// (patches/@githubocto__flat-ui.patch) the cached build kept bundling the
// unpatched copy; this note forced a clean compile (2026-12-06).

/**
 * @type {import('next').NextConfig}
 */
const nextConfig = {
  // Spike (flwrprd-8ks): Prisma must resolve its Workers build; `sharp` is a
  // native module Workers can't load.
  serverExternalPackages: ['@prisma/client', '.prisma/client', '@prisma/adapter-pg', 'pg'],
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  webpack: (config, { isServer }) => {
    // One browser page imports a server helper. Prisma ships an empty browser
    // build; the Postgres driver does not.
    if (!isServer) config.resolve.alias['@prisma/adapter-pg'] = false;
    // mdx-mermaid pulls in a headless browser it never needs at runtime here.
    config.resolve.alias.puppeteer = false;
    return config;
  },
  outputFileTracingIncludes: {
    '/api/og/[user]/[project]/[[...slug]]': [
      './components/og/fonts/*',
      './components/og/flowershow-mark.png',
    ],
  },
  experimental: {
    globalNotFound: true,
    serverActions: {
      allowedOrigins: [
        'cloud.localhost:3000',
        env.NEXT_PUBLIC_ROOT_DOMAIN,
        env.NEXT_PUBLIC_CLOUD_DOMAIN,
      ],
    },
  },
  images: {
    remotePatterns: [{ hostname: '*' }],
    // Non-production deployments (staging + PR previews) sit behind Vercel
    // Deployment Protection. The image optimizer runs server-side and its
    // outbound fetch to a protected site host carries no SSO cookie, so it gets
    // bounced to the Vercel login page and every optimized image breaks.
    // Skipping optimization makes the browser load images directly, where the
    // logged-in user's SSO cookie lets the request through.
    unoptimized: env.NEXT_PUBLIC_VERCEL_ENV !== 'production',
  },
  skipTrailingSlashRedirect: true,
  compiler: {
    removeConsole:
      process.env.NODE_ENV === 'production'
        ? {
            exclude: ['error'],
          }
        : false,
  },
};

export default nextConfig;
