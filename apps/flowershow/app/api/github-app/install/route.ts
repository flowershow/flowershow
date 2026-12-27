import { GitHubAppInstallQuerySchema } from '@flowershow/api-contract';
import { type NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { env } from '@/env.mjs';
import {
  createInstallState,
  installStateCookieAttributes,
  installStateCookieName,
} from '@/lib/github-install-state';
import { authOptions } from '@/server/auth';

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const cloudOrigin = `${isSecure ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;

/**
 * Start a GitHub App install: mint a signed, single-use state for the signed-in
 * user, put its nonce in a host-only cookie on this (cloud) host, and redirect
 * to GitHub. The callback (same host) only accepts the state alongside that
 * cookie. This is a plain route handler rather than a tRPC call so the
 * Set-Cookie header reliably reaches the browser.
 * GET /api/github-app/install
 */
export async function GET(request: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    // Bring them back here after signing in: the CLI and API hand this link to
    // people who may not be signed in.
    const back = `${request.nextUrl.pathname}${request.nextUrl.search}`;
    return NextResponse.redirect(
      `${cloudOrigin}/login?callbackUrl=${encodeURIComponent(back)}`,
    );
  }

  const parsed = GitHubAppInstallQuerySchema.safeParse({
    suggested_target_id:
      request.nextUrl.searchParams.get('suggested_target_id') ?? undefined,
  });

  const { state, nonce } = await createInstallState(session.user.id);

  const installUrl = new URL(
    `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new`,
  );
  installUrl.searchParams.set('state', state);
  if (parsed.success && parsed.data.suggested_target_id) {
    installUrl.searchParams.set(
      'suggested_target_id',
      parsed.data.suggested_target_id,
    );
  }

  const response = NextResponse.redirect(installUrl.toString());
  response.cookies.set(
    installStateCookieName(),
    nonce,
    installStateCookieAttributes(),
  );
  // The redirect carries a fresh secret; never cache it.
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
