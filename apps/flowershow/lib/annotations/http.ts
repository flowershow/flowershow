import { ANNOTATION_LIMITS } from '@flowershow/api-contract';
import { roleAllows, siteRole, type SiteAuthzFields } from '@/lib/site-authz';
import { after, type NextRequest, NextResponse } from 'next/server';
import { validateAccessToken } from '@/lib/cli-auth';
import { siteAccessDenied } from '@/lib/site-auth';
import { isMembersOnly } from '@/lib/privacy-mode';
import PostHogClient from '@/lib/server-posthog';
import {
  getSiteManagerFromRequest,
  isSameOriginRequest,
  readOwnerCookie,
} from '@/lib/site-owner-session';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';

export function errorResponse(status: number, error: string, message: string) {
  return NextResponse.json({ error, message }, { status });
}

/** 400 for a body that failed its contract schema. */
export function invalidBodyResponse(
  error: { message: string },
  message: string,
) {
  return NextResponse.json(
    { error: 'bad_request', error_description: error.message, message },
    { status: 400 },
  );
}

/**
 * Read a small JSON request body: JSON content type only (text/plain and form
 * posts reach a cross-site page without a preflight), capped at
 * ANNOTATION_LIMITS.bodyBytes. Returns the parsed value (null if it isn't
 * JSON, left for the schema to reject) or an error response.
 */
export async function readJsonBody(
  request: NextRequest,
  tooLargeMessage: string,
): Promise<{ json: unknown } | { response: NextResponse }> {
  if (
    !request.headers
      .get('content-type')
      ?.toLowerCase()
      .startsWith('application/json')
  )
    return {
      response: errorResponse(415, 'unsupported_media_type', 'Send JSON'),
    };
  const tooLarge = {
    response: errorResponse(413, 'payload_too_large', tooLargeMessage),
  };
  if (
    Number(request.headers.get('content-length')) > ANNOTATION_LIMITS.bodyBytes
  )
    return tooLarge;
  const text = await request.text();
  if (Buffer.byteLength(text) > ANNOTATION_LIMITS.bodyBytes) return tooLarge;
  try {
    return { json: JSON.parse(text) };
  } catch {
    return { json: null };
  }
}

/**
 * Site-manager check for routes that are also open to visitors. True only when
 * the caller presented credentials (bearer token or owner cookie) of someone
 * who may manage the site (owner, or editor while Premium); an anonymous
 * caller, or bad credentials, is simply "not a manager".
 */
export async function isSiteManager(
  request: NextRequest,
  siteId: string,
  loadSite: (
    userId: string,
  ) => Promise<({ id: string } & SiteAuthzFields) | null>,
): Promise<boolean> {
  return (await siteManagerId(request, siteId, loadSite)) !== null;
}

/** Like {@link isSiteManager}, but returns the manager's user id (null when not a manager). */
export async function siteManagerId(
  request: NextRequest,
  siteId: string,
  loadSite: (
    userId: string,
  ) => Promise<({ id: string } & SiteAuthzFields) | null>,
): Promise<string | null> {
  if (
    !request.headers.has('authorization') &&
    !readOwnerCookie(request.headers)
  )
    return null;
  const manager = await authorizeSiteManager(request, siteId, loadSite);
  return 'response' in manager ? null : manager.userId;
}

/**
 * Authenticate someone who may work on the site (owner, or admin or editor
 * while the site is Premium; `need: 'admin'` leaves out editors): a CLI/PAT bearer token, or (in the browser, on the site's
 * own host) the site-scoped owner cookie from the owner sign-in handshake.
 * Order is credential, site, role: a bad token never learns whether a site
 * exists. `loadSite` is only called once a credential is valid, with that
 * user's id, so it can filter `members` to them (`siteAuthzSelect(userId)`).
 */
export async function authorizeSiteManager<
  Site extends { id: string } & SiteAuthzFields,
>(
  request: NextRequest,
  siteId: string,
  loadSite: (userId: string) => Promise<Site | null>,
  need: 'publish' | 'admin' = 'publish',
): Promise<{ site: Site; userId: string } | { response: NextResponse }> {
  if (
    !request.headers.has('authorization') &&
    readOwnerCookie(request.headers)
  ) {
    return authorizeSiteManagerCookie(request, siteId, loadSite, need);
  }
  const auth = await validateAccessToken(request);
  if (!auth?.userId) {
    return {
      response: errorResponse(401, 'unauthorized', 'Not authenticated'),
    };
  }
  const site = await loadSite(auth.userId);
  if (!site)
    return { response: errorResponse(404, 'not_found', 'Site not found') };
  const denied = siteAccessDenied(siteRole(auth.userId, site), need);
  if (denied) return { response: denied };
  return { site, userId: auth.userId };
}

async function authorizeSiteManagerCookie<
  Site extends { id: string } & SiteAuthzFields,
>(
  request: NextRequest,
  siteId: string,
  loadSite: (userId: string) => Promise<Site | null>,
  need: 'publish' | 'admin',
): Promise<{ site: Site; userId: string } | { response: NextResponse }> {
  // Cookies ride along on requests from sibling *.flowershow.me sites (same
  // site, so SameSite=Lax doesn't help): writes must come from this origin.
  if (
    request.method !== 'GET' &&
    request.method !== 'HEAD' &&
    !isSameOriginRequest(request)
  ) {
    return {
      response: errorResponse(403, 'forbidden', 'Cross-origin request'),
    };
  }
  // Capture the site the loader returns, so we can hand it back to the caller.
  const loaded: { site: Site | null; uid: string | null } = {
    site: null,
    uid: null,
  };
  const userId = await getSiteManagerFromRequest(
    request,
    siteId,
    async (uid) => {
      loaded.uid = uid;
      return (loaded.site = await loadSite(uid));
    },
    need,
  );
  // A valid cookie from someone who may publish but not admin is told so;
  // everyone else (removed, lapsed, never a member) stays 401.
  if (!userId && loaded.site && loaded.uid) {
    const role = siteRole(loaded.uid, loaded.site);
    if (roleAllows(role, 'publish')) {
      const denied = siteAccessDenied(role, need);
      if (denied) return { response: denied };
    }
  }
  if (!loaded.site || !userId) {
    return {
      response: errorResponse(401, 'unauthorized', 'Not authenticated'),
    };
  }
  return { site: loaded.site, userId };
}

/** Copy for a reader who may read a members-only site but not comment on it. */
export const ASK_FOR_COMMENTER_ACCESS = 'Ask for commenter access';

/**
 * Members-only sites: the signed-in commenter (or above) behind a visitor
 * write, with the name to store on it (the account's name, else its username;
 * never the email). Null on PUBLIC and PASSWORD sites, where today's rule
 * applies (anyone who can read the page, free-text name). Call it after
 * `openPage` has passed, so a refusal here is about the role, not the page.
 */
export async function authorizeVisitorComment(
  request: NextRequest,
  site: { id: string; privacyMode: string },
): Promise<{ authorName: string } | { response: NextResponse } | null> {
  if (!isMembersOnly(site.privacyMode)) return null;
  const viewer = await getSiteViewer(site.id, request.headers);
  if (!viewer || !roleAllows(viewer.role, 'read'))
    return {
      response: errorResponse(
        404,
        'not_found',
        'Annotations are not on for this page',
      ),
    };
  if (!roleAllows(viewer.role, 'comment'))
    return {
      response: errorResponse(403, 'forbidden', ASK_FOR_COMMENTER_ACCESS),
    };
  // The site cookie is SameSite=Lax and sibling *.flowershow.me sites are
  // same-site: writes must come from this origin.
  if (!isSameOriginRequest(request))
    return {
      response: errorResponse(403, 'forbidden', 'Cross-origin request'),
    };
  const authorName = await accountAuthorName(viewer.userId);
  if (authorName === null)
    return {
      response: errorResponse(
        404,
        'not_found',
        'Annotations are not on for this page',
      ),
    };
  return { authorName };
}

/**
 * The name a members-only site shows on an account's notes, replies and
 * resolves: the account's name, else its username (never the email), capped
 * at the annotation name limit. Null if the account no longer exists.
 */
export async function accountAuthorName(
  userId: string,
): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, username: true },
  });
  if (!user) return null;
  return (user.name?.trim() || user.username).slice(0, ANNOTATION_LIMITS.name);
}

/**
 * Send an analytics event after the response, so it never slows or breaks the
 * request. Never pass note text, names or any visitor identifier.
 */
export function track(
  distinctId: string,
  event: string,
  properties: Record<string, unknown>,
) {
  after(async () => {
    const posthog = PostHogClient();
    posthog.capture({ distinctId, event, properties });
    await posthog.shutdown();
  });
}
