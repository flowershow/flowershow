import type { NextRequest } from 'next/server';
import { escapeHtml } from '@/lib/escape-html';
import { isSiteOwnHost } from '@/lib/site-host';
import { consumeOwnerCode } from '@/lib/site-owner-code';
import {
  ownerCookieAttributes,
  ownerCookieName,
  RETRY_STATE_PREFIX,
  readStateCookie,
  SITE_PATHS,
  STATE_PATTERN,
  safeReturnPath,
  signOwnerToken,
  stateCookieAttributes,
  stateCookieName,
} from '@/lib/site-owner-session';
import prisma from '@/server/db';

const NO_STORE = {
  'Cache-Control': 'no-store',
  // The code is in this URL; keep it out of Referer headers.
  'Referrer-Policy': 'no-referrer',
};

function serializeCookie(
  name: string,
  value: string,
  attrs: { path: string; maxAge: number; secure: boolean },
) {
  return [
    `${name}=${value}`,
    `Path=${attrs.path}`,
    `Max-Age=${attrs.maxAge}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(attrs.secure ? ['Secure'] : []),
  ].join('; ');
}

/** `Set-Cookie` that removes the state cookie: each state is good for one callback. */
function clearStateCookie() {
  return serializeCookie(stateCookieName(), '', stateCookieAttributes(0));
}

function signinPath(returnPath: string) {
  return `${SITE_PATHS.signin}?return=${encodeURIComponent(returnPath)}`;
}

/** The dead end: sign-in failed and starting again by itself won't help. */
function failed(returnPath: string, opts: { clearState?: boolean } = {}) {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    ...NO_STORE,
  });
  if (opts.clearState) headers.append('Set-Cookie', clearStateCookie());
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign-in didn't finish</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#18181b;background:#fff}h1{font-size:1.25rem}a{display:inline-block;padding:.5rem 1rem;border-radius:.375rem;color:#fff;background:#18181b;text-decoration:none}@media(prefers-color-scheme:dark){body{color:#f4f4f5;background:#09090b}a{color:#18181b;background:#f4f4f5}}</style></head><body>` +
      `<h1>Sign-in didn't finish</h1>` +
      `<p>This can happen if you took more than 10 minutes, or if your browser blocks cookies for this site. Sign in again. If you end up back here, allow cookies or try another browser.</p>` +
      `<p><a href="${escapeHtml(signinPath(returnPath))}">Sign in</a></p></body></html>`,
    { status: 400, headers },
  );
}

/**
 * The callback can't be used here (no matching state cookie, or a spent code):
 * start sign-in again on this host. It sets no site cookie and uses nothing
 * from the failed attempt, so it is the same as following a link to signin: the
 * browser ends up signed in as its own Flowershow account, never the one a
 * planted callback link was made for. Once only: see RETRY_STATE_PREFIX.
 */
function restart(
  returnPath: string,
  state: string | null,
  opts: { clearState?: boolean } = {},
) {
  if (state?.startsWith(RETRY_STATE_PREFIX)) return failed(returnPath, opts);
  const headers = new Headers({
    // Relative: stays on this host whatever `return` said.
    Location: `${signinPath(returnPath)}&retry=1`,
    ...NO_STORE,
  });
  if (opts.clearState) headers.append('Set-Cookie', clearStateCookie());
  return new Response(null, { status: 303, headers });
}

/** Constant-time string equality (runtime-agnostic: no node:crypto). */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the callback's `state` is well formed and matches this browser's state cookie. */
function stateMatches(request: NextRequest, state: string | null): boolean {
  if (!state || !STATE_PATTERN.test(state)) return false;
  const cookie = readStateCookie(request.headers);
  return cookie !== null && constantTimeEqual(cookie, state);
}

/**
 * GET /_flowershow/site/callback?code=&state=&return=  (site host; middleware
 * rewrites it here with the host's own site id; `/_flowershow/owner/callback`
 * routes the same)
 *
 * Step 3 of the sign-in handshake: check that this browser started the flow
 * (the `state` matches the state cookie set by signin on this host), redeem the
 * one-time code and set the site cookie on this host only. The cookie
 * identifies the account for any role, or none: access is decided per request.
 * If the check fails (a link opened late or in another browser), sign-in starts
 * again here once, then stops at an error page.
 */
export async function GET(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
  const { siteId } = await props.params;
  const params = request.nextUrl.searchParams;
  const returnPath = safeReturnPath(params.get('return'));
  const host = request.headers.get('host') ?? '';

  const site = await prisma.site.findUnique({
    where: { id: siteId },
    select: { id: true, subdomain: true, customDomain: true },
  });
  // Only ever set the cookie on the site's own host.
  if (!site || !isSiteOwnHost(host, site)) return failed(returnPath);
  // Spend the code whenever one is presented, before the state check: a
  // callback URL read by same-origin script after a failed state check must
  // not stay redeemable elsewhere. The code only matches on the host it was
  // issued for (see createOwnerCode).
  const userId = await consumeOwnerCode(params.get('code'), site.id, host);
  const state = params.get('state');
  // A callback link opened in a browser that did not start sign-in sets nothing.
  if (!stateMatches(request, state)) return restart(returnPath, state);
  // From here the state has matched: clear it whatever happens next.
  if (!userId) return restart(returnPath, state, { clearState: true });

  const token = await signOwnerToken({ siteId: site.id, userId, host });
  const headers = new Headers({
    // Relative: stays on this host whatever `return` said.
    Location: returnPath,
    ...NO_STORE,
  });
  headers.append(
    'Set-Cookie',
    serializeCookie(ownerCookieName(), token, ownerCookieAttributes()),
  );
  headers.append('Set-Cookie', clearStateCookie());
  return new Response(null, { status: 303, headers });
}
