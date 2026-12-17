import { type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { env } from '@/env.mjs';
import { escapeHtml } from '@/lib/escape-html';
import { INVITABLE_ROLES, siteAuthzSelect, siteRole } from '@/lib/site-authz';
import {
  getSiteOwnOrigin,
  isSiteOwnHost,
  normalizeHost,
} from '@/lib/site-host';
import { createOwnerCode } from '@/lib/site-owner-code';
import {
  isSameOriginRequest,
  SITE_PATHS,
  STATE_PATTERN,
  safeReturnPath,
} from '@/lib/site-owner-session';
import {
  AUTO_ACCEPT_ROLES,
  acceptPendingInvite,
  findPendingInvite,
} from '@/server/api/routers/site-member';
import { authOptions } from '@/server/auth';
import prisma from '@/server/db';

const NO_STORE = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
};

const ROLE_LABELS: Record<string, string> = {
  VIEWER: 'a viewer',
  COMMENTER: 'a commenter',
  EDITOR: 'an editor',
  ADMIN: 'an admin',
};

/** Viewer or commenter: accepted by a plain Continue. */
function isReaderRole(role: string) {
  return (AUTO_ACCEPT_ROLES as readonly string[]).includes(role);
}

function isSecureEnv() {
  return (
    env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
    env.NEXT_PUBLIC_VERCEL_ENV === 'preview'
  );
}

function cloudOrigin() {
  return `${isSecureEnv() ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`;
}

function isCloudHost(request: Request) {
  return (
    normalizeHost(request.headers.get('host')) ===
    normalizeHost(env.NEXT_PUBLIC_CLOUD_DOMAIN)
  );
}

function redirect(location: string, status: 302 | 303 = 302) {
  return new Response(null, {
    status,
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
 * The page that asks before a code goes to `target`: a POST of the same
 * handshake back to authorize issues it. On the cloud host, so the account's
 * email may show here (never on a site host).
 */
function confirmPage(args: {
  siteId: string;
  target: string;
  email: string | null;
  returnPath: string;
  state: string;
  startHost: string;
  /** Set when there is a pending invite Continue would accept. */
  joining?: { projectName: string; role: string } | null;
}) {
  const host = escapeHtml(new URL(args.target).host);
  const who = args.email ? ` as ${escapeHtml(args.email)}` : '';
  const join = args.joining
    ? ` You'll join ${escapeHtml(args.joining.projectName)} as ${ROLE_LABELS[args.joining.role] ?? 'a viewer'}.`
    : '';
  // An editor or admin invite is accepted only when the button says so, and
  // only for the role named here.
  const publisherRole =
    args.joining && !isReaderRole(args.joining.role) ? args.joining.role : null;
  const button = publisherRole ? 'Accept and continue' : 'Continue';
  const action = `/api/sites/id/${encodeURIComponent(args.siteId)}/owner/authorize`;
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Continue to ${host}? · Flowershow</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#18181b;background:#fff}@media(prefers-color-scheme:dark){body{color:#f4f4f5;background:#09090b}a{color:#a5b4fc}}h1{font-size:1.25rem;overflow-wrap:anywhere}p{overflow-wrap:anywhere}button{font:inherit;padding:.5rem 1rem;margin-right:1rem;cursor:pointer}</style></head><body><h1>Continue to ${host}?</h1><p>You're signed in to Flowershow${who}. ${host} will know it's you.${join}</p><form method="POST" action="${escapeHtml(action)}">${hidden('return', args.returnPath)}${hidden('state', args.state)}${hidden('host', args.startHost)}${publisherRole ? hidden('accept', publisherRole) : ''}<button type="submit">${button}</button><a href="/">Cancel</a></form></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // Not `no-referrer`: with it, Chromium and WebKit send `Origin: null` on
      // the form POST, which the same-origin check refuses. `same-origin`
      // still sends nothing to other hosts.
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      // `form-action` also covers the POST's redirect, so it names the target.
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(args.target).origin}; frame-ancestors 'none'`,
    },
  });
}

/** The handshake's fields, cleaned, and the GET URL that carries them. */
function readHandshake(siteId: string, params: URLSearchParams) {
  const returnPath = safeReturnPath(params.get('return'));
  const rawState = params.get('state');
  const state = rawState && STATE_PATTERN.test(rawState) ? rawState : null;
  const startHost = normalizeHost(params.get('host'));
  const selfPath =
    `/api/sites/id/${encodeURIComponent(siteId)}/owner/authorize?return=${encodeURIComponent(returnPath)}` +
    (state ? `&state=${state}` : '') +
    (state && startHost ? `&host=${encodeURIComponent(startHost)}` : '');
  return { returnPath, state, startHost, selfPath };
}

/**
 * The handshake shared by GET and POST, once the request is on the cloud
 * host. `confirmed` is true only for the confirm page's POST (Origin already
 * checked); a GET issues the code silently only to a member's own subdomain.
 */
async function handshake(
  siteId: string,
  params: URLSearchParams,
  confirmed: boolean,
) {
  const { returnPath, state, startHost, selfPath } = readHandshake(
    siteId,
    params,
  );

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
      projectName: true,
      ...siteAuthzSelect(userId),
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
  const targetHost = new URL(target).host;

  // Silent only for an existing member (any role, `lapsed` included: nothing
  // new is revealed) going to the site's Flowershow subdomain. A custom
  // domain's DNS owner could take the cookie, and a non-member's visit would
  // identify them to the site owner: a person confirms both. The role is read
  // before any invite is accepted, so a pending invite never skips this.
  if (!confirmed) {
    const toSubdomain = isSiteOwnHost(targetHost, {
      subdomain: site.subdomain,
      customDomain: null,
    });
    if (!toSubdomain || siteRole(userId, site) === null) {
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      // Say so when there is a pending invite: Continue accepts a reader
      // one, Accept and continue an editor or admin one. A failed lookup only
      // drops the sentence.
      const invite = await findPendingInvite(
        prisma,
        userId,
        site.id,
        INVITABLE_ROLES,
      ).catch(() => null);
      return confirmPage({
        joining: invite
          ? { projectName: site.projectName, role: invite.role }
          : null,
        siteId: site.id,
        target,
        email: user?.email ?? null,
        returnPath,
        state,
        startHost,
      });
    }
  } else {
    // Confirmed: accept a pending invite to this site for the account's
    // email, so an invitee is let straight in. A plain Continue accepts only
    // a viewer or commenter invite; an editor or admin one only when the page
    // said "Accept and continue" (`accept=<role>`), and only for the role the
    // page named, so a stale page never accepts a re-sent invite for another
    // role. Any refusal just means no accept.
    const shown = params.get('accept');
    const accepted = INVITABLE_ROLES.find((r) => r === shown);
    await acceptPendingInvite(
      prisma,
      userId,
      site.id,
      accepted && !isReaderRole(accepted) ? [accepted] : undefined,
    );
  }

  // The code only redeems on the host it is sent to.
  const code = await createOwnerCode(site.id, userId, targetHost);
  return redirect(
    `${target}${SITE_PATHS.callback}?code=${encodeURIComponent(code)}&state=${state}&return=${encodeURIComponent(returnPath)}`,
    confirmed ? 303 : 302,
  );
}

/**
 * GET /api/sites/id/:siteId/owner/authorize?return=/path&state=&host=  (cloud host)
 *
 * Step 2 of the site sign-in handshake, for every role. Checks the account
 * session, then sends the browser back to the site host where sign-in started
 * with a one-time code and the `state`. The site cookie a code buys only
 * identifies the account; every consumer derives the role per request. The
 * destination host is `host` (where the state cookie is) only when it is the
 * site's subdomain host or its live custom domain, else the site's own
 * origin; never any other host from the request. The code is bound to that
 * destination host and redeems nowhere else. `return` is reduced to a
 * relative path.
 * The code goes out silently only to an existing member (or the owner) on the
 * site's subdomain; otherwise this answers with a confirm page whose form
 * POSTs here. A pending invite is accepted only on that POST.
 * Not signed in: go to login, then come back here. No valid `state` (a
 * bookmark, an account switch): restart at the site's own signin.
 */
export async function GET(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
  const { siteId } = await props.params;
  const query = request.nextUrl.searchParams;

  // The account session cookie is only on *.flowershow.app; run on the cloud host.
  if (!isCloudHost(request)) {
    return redirect(`${cloudOrigin()}${readHandshake(siteId, query).selfPath}`);
  }

  return handshake(siteId, query, false);
}

/**
 * POST /api/sites/id/:siteId/owner/authorize  (cloud host; form: return, state, host, accept)
 *
 * The confirm page's **Continue** (or **Accept and continue**). Runs the same
 * checks as GET, accepts a pending viewer or commenter invite for the
 * account's email (with `accept=<role>`, an editor or admin invite of that role), then issues the
 * code and answers 303 to the callback. Only from a page on the cloud host:
 * the session cookie is SameSite=Lax, which stops cross-site POSTs, but sibling
 * `*.flowershow.app` hosts are same-site and would carry it. The Origin check
 * is the only barrier against a forged POST from them.
 */
export async function POST(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
  const { siteId } = await props.params;
  if (!isCloudHost(request) || !isSameOriginRequest(request)) {
    return text(403, 'This request did not come from Flowershow.');
  }
  const fields = new URLSearchParams();
  try {
    const form = await request.formData();
    for (const name of ['return', 'state', 'host', 'accept']) {
      const value = form.get(name);
      if (typeof value === 'string') fields.set(name, value);
    }
  } catch {
    // Not a form: no state, so the handshake restarts at the site's signin.
  }
  return handshake(siteId, fields, true);
}
