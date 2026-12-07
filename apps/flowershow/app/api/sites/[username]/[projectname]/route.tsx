import { NextRequest, NextResponse } from 'next/server';
import {
  restRole,
  roleAllows,
  siteAuthzSelect,
  siteRole,
  type SiteAuthzFields,
  type SiteRole,
} from '@/lib/site-authz';
import { siteAccessDenied } from '@/lib/site-auth';
import type {
  SiteLookupPublicResponse,
  SiteLookupResponse,
} from '@flowershow/api-contract';
import { isRestricted } from '@/lib/privacy-mode';
import { isSiteOwnHost } from '@/lib/site-host';
import { readOwnerCookie } from '@/lib/site-owner-session';
import { getSiteViewer } from '@/lib/site-viewer';
import { InternalSite, internalSiteSelect } from '@/lib/db/internal';
import { validateAccessToken } from '@/lib/cli-auth';
import prisma from '@/server/db';
import { ANONYMOUS_USER_ID } from '@/lib/anonymous-user';

// The response depends on the caller's cookie and forwarded host: never cache it.
const NO_STORE = {
  'Cache-Control': 'no-store',
  Vary: 'Cookie, x-flowershow-site-host',
};

export async function GET(
  req: NextRequest,
  props: {
    params: Promise<{
      username: string;
      projectname: string;
    }>;
  },
) {
  const params = await props.params;
  const { username, projectname } = params;

  // Check for optional authentication
  const auth = await validateAccessToken(req).catch(() => null);

  // Signed-in callers also load their own membership (filtered to them), so
  // owners and Premium editors get the extended data below.
  const select = auth?.userId
    ? { ...internalSiteSelect, ...siteAuthzSelect(auth.userId) }
    : internalSiteSelect;

  // `userId` and `members` are only loaded for a signed-in caller.
  let site: (InternalSite & Partial<SiteAuthzFields>) | null = null;

  if (username === '_domain') {
    site = await prisma.site.findUnique({
      where: {
        customDomain: projectname,
      },
      select,
    });
  } else if (username === '_subdomain') {
    site = await prisma.site.findUnique({
      where: {
        subdomain: projectname,
      },
      select,
    });
  } else if (username === 'anon') {
    site = await prisma.site.findFirst({
      where: {
        projectName: projectname,
        userId: ANONYMOUS_USER_ID,
      },
      select,
    });
  } else {
    site = await prisma.site.findFirst({
      where: {
        user: {
          username,
        },
        projectName: projectname,
      },
      select,
    });
  }

  if (!site) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  // Expired anonymous sites stop being served before the cleanup cron runs.
  // The middleware resolves *-anon subdomains through this lookup.
  if (site.isTemporary && site.expiresAt && site.expiresAt <= new Date()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const role =
    auth?.userId && site.userId && site.members
      ? siteRole(auth.userId, {
          userId: site.userId,
          plan: site.plan,
          planSource: site.planSource,
          members: site.members,
        })
      : null;

  // A member of a lapsed site is told why (403 premium_required). Only call
  // siteAccessDenied for lapsed: it also returns 403 for a null role, and
  // strangers and removed members must keep getting the public fields.
  if (role === 'lapsed') {
    const denied = siteAccessDenied(role);
    if (denied) return denied;
  }

  // If the caller may publish to the site (owner, or a Premium admin or
  // editor), return extended data for CLI usage.
  if (role && role !== 'lapsed' && roleAllows(role, 'publish')) {
    const extendedSite = await prisma.site.findUnique({
      where: { id: site.id },
      select: {
        id: true,
        projectName: true,
        ghRepository: true,
        ghBranch: true,
        customDomain: true,
        subdomain: true,
        rootDir: true,
        plan: true,
        privacyMode: true,
        createdAt: true,
        updatedAt: true,
        userId: true,
        user: {
          select: {
            username: true,
          },
        },
        _count: {
          select: { blobs: true },
        },
        blobs: {
          select: {
            size: true,
          },
        },
      },
    });

    if (extendedSite) {
      const totalSize = extendedSite.blobs.reduce(
        (sum, blob) => sum + blob.size,
        0,
      );

      const siteUrl = extendedSite.customDomain
        ? `https://${extendedSite.customDomain}`
        : `https://${extendedSite.subdomain}.${process.env.NEXT_PUBLIC_SITE_DOMAIN}`;

      return NextResponse.json(
        {
          site: {
            id: extendedSite.id,
            projectName: extendedSite.projectName,
            ghRepository: extendedSite.ghRepository,
            ghBranch: extendedSite.ghBranch,
            customDomain: extendedSite.customDomain,
            subdomain: extendedSite.subdomain,
            rootDir: extendedSite.rootDir,
            plan: extendedSite.plan,
            url: siteUrl,
            fileCount: extendedSite._count.blobs,
            totalSize,
            updatedAt: extendedSite.updatedAt.toISOString(),
            createdAt: extendedSite.createdAt.toISOString(),
            role: restRole(role),
            access: role,
            owner: { username: extendedSite.user.username },
          },
        } satisfies SiteLookupResponse,
        { headers: NO_STORE },
      );
    }
  }

  // The middleware forwards the reader's site-session cookie and the host it
  // serves, so the edge gate can admit invited readers by role. Only cookie
  // holders on restricted sites cost a second query; the cookie is verified
  // for this site and that host, so a forwarded host can't borrow another
  // site's session. Bearer-token callers never get a viewerRole.
  let viewerRole: SiteRole | null = null;
  const host = req.headers.get('x-flowershow-site-host');
  if (
    !auth &&
    isRestricted(site.privacyMode) &&
    host &&
    readOwnerCookie(req.headers) &&
    isSiteOwnHost(host, site)
  ) {
    // A failed role lookup leaves viewerRole null: the gate then falls back
    // to the login page, never open.
    const viewer = await getSiteViewer(site.id, req.headers, { host }).catch(
      (error: unknown) => {
        console.error(
          `Site lookup: viewer role lookup failed for site ${site.id}:`,
          error instanceof Error ? error.message : error,
        );
        return null;
      },
    );
    viewerRole = viewer?.role ?? null;
  }

  // Anyone who knows a site's public hostname can reach this unauthenticated,
  // so return only the fields the middleware needs — never internal metadata.
  const body = {
    id: site.id,
    subdomain: site.subdomain,
    customDomain: site.customDomain,
    projectName: site.projectName,
    privacyMode: site.privacyMode,
    tokenVersion: site.tokenVersion,
    user: { username: site.user.username },
    // Unclaimed anonymous site: the middleware adds abuse controls (flowershow-ctv).
    anonymous: site.user.id === ANONYMOUS_USER_ID,
    ...(auth ? {} : { viewerRole }),
  } satisfies SiteLookupPublicResponse;
  return NextResponse.json(body, { headers: NO_STORE });
}
