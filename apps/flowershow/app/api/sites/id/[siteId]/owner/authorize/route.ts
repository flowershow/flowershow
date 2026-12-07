import { type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { env } from '@/env.mjs';
import { createOwnerCode } from '@/lib/site-owner-code';
import {
  SITE_PATHS,
  STATE_PATTERN,
  safeReturnPath,
} from '@/lib/site-owner-session';
import {
  getSiteOwnOrigin,
  isSiteOwnHost,
  normalizeHost,
} from '@/lib/site-host';
import { acceptPendingReaderInvite } from '@/server/api/routers/site-member';
import { authOptions } from '@/server/auth';
import prisma from '@/server/db';

const NO_STORE = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
};

function isSecureEnv() {
  return (
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview'
  );
}

function cloudOrigin() {
  return `${isSecureEnv() ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;
}

function redirect(location: string) {
  return new Response(null, {
    status: 302,
    headers: { Location: location, ...NO_STORE },
  });
}

function text(status: number, body: string) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...NO_STORE },
  });
}

/**
 * GET /api/sites/id/:siteId/owner/authorize?return=/path&state=&host=  (cloud host)
 *
 * Step 2 of the site sign-in handshake, for every role. Checks the account
 * session, then sends the browser back to the site host where sign-in started
 * with a one-time code and the `state`. Any signed-in account gets a code: the
 * site cookie it buys only identifies the account, and every consumer derives
 * the role per request. The destination host is `host` (where the state cookie
 * is) only when it is the site's subdomain host or its live custom domain,
 * else the site's own origin; never any other host from the request. The code
 * is bound to that destination host and redeems nowhere else. `return` is
 * reduced to a relative path. With a valid state, a pending viewer or
 * commenter invite for the account's email is accepted first.
 * Not signed in: go to login, then come back here. No valid `state` (a
 * bookmark, an account switch): restart at the site's own signin.
 */
export async function GET(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
  const { siteId } = await props.params;
  const query = request.nextUrl.searchParams;
  const returnPath = safeReturnPath(query.get('return'));
  const rawState = query.get('state');
  const state = rawState && STATE_PATTERN.test(rawState) ? rawState : null;
  const startHost = normalizeHost(query.get('host'));
  const selfPath =
    `/api/sites/id/${encodeURIComponent(siteId)}/owner/authorize?return=${encodeURIComponent(returnPath)}` +
    (state ? `&state=${state}` : '') +
    (state && startHost ? `&host=${encodeURIComponent(startHost)}` : '');

  // The account session cookie is only on *.flowershow.app; run on the cloud host.
  if (
    normalizeHost(request.headers.get('host')) !==
    normalizeHost(env.NEXT_PUBLIC_CLOUD_DOMAIN)
  ) {
    return redirect(`${cloudOrigin()}${selfPath}`);
  }

  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) {
    return redirect(
      `${cloudOrigin()}/login?callbackUrl=${encodeURIComponent(selfPath)}`,
    );
  }

  const site = await prisma.site.findUnique({
    where: { id: siteId },
    select: {
      id: true,
      subdomain: true,
      customDomain: true,
      customDomainLiveAt: true,
    },
  });
  if (!site) {
    return text(403, 'You are signed in, but you cannot manage this site.');
  }
  const origin = getSiteOwnOrigin(site);
  if (!origin) return text(404, 'This site has no address to sign in to.');

  if (!state) {
    return redirect(
      `${origin}${SITE_PATHS.signin}?return=${encodeURIComponent(returnPath)}`,
    );
  }

  // Accept a pending viewer or commenter invite to this site for the
  // account's email, so an invited reader is let straight in. A well-formed
  // `state` only shows the request has the shape of a handshake (any page can
  // start one), not that the user chose to sign in here; the defence is that
  // only reader invites are accepted, never editor or admin (see the helper).
  // Any refusal just means no auto-accept.
  await acceptPendingReaderInvite(prisma, userId, site.id);

  // Only hosts known to reach us: the subdomain, or the custom domain once it
  // is live (`/_login` on it marks it live). A custom domain that is not live
  // may point anywhere, so it never receives a code.
  const startsOnServedHost = isSiteOwnHost(startHost, {
    subdomain: site.subdomain,
    customDomain: site.customDomainLiveAt ? site.customDomain : null,
  });
  const target = startsOnServedHost
    ? `${isSecureEnv() ? 'https' : 'http'}://${startHost}`
    : origin;
  // The code only redeems on the host it is sent to.
  const code = await createOwnerCode(site.id, userId, new URL(target).host);
  return redirect(
    `${target}${SITE_PATHS.callback}?code=${encodeURIComponent(code)}&state=${state}&return=${encodeURIComponent(returnPath)}`,
  );
}
