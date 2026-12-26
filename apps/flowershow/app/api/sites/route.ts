import {
  CreateSiteRequestSchema,
  ListSitesQuerySchema,
  type CreateSiteResponse,
  type ListSitesResponse,
} from '@flowershow/api-contract';
import { NextRequest, NextResponse } from 'next/server';
import { SiteCreatedEmail } from '@/emails/site-created';
import {
  checkCliVersion,
  getClientInfo,
  validateAccessToken,
} from '@/lib/cli-auth';
import { sendEmail } from '@/lib/email';
import { startedPublishing } from '@/lib/new-account';
import PostHogClient from '@/lib/server-posthog';
import {
  SITE_CREATE_LIMIT_MESSAGE,
  siteCreateAllowed,
} from '@/lib/site-create-limit';
import {
  PUBLISH_ROLES,
  restRole,
  roleAllows,
  siteAuthzSelect,
  siteRole,
} from '@/lib/site-authz';
import { SITE_CONFIG_DEFAULTS } from '@/lib/site-config';
import { reconcileAfterSiteChange } from '@/lib/site-plans';
import { buildSubdomain, ensureUniqueSubdomain } from '@/lib/site-subdomain';
import { createSiteCollection, deleteSiteCollection } from '@/lib/typesense';
import { validateSiteName } from '@/lib/validate-site-name';
import prisma from '@/server/db';
import { githubSyncConflict } from '@/lib/github-sync-guard';

/**
 * POST /api/sites
 * Create a new site for direct publishing (CLI, Obsidian plugin, or other integrations)
 * Accepts both fs_cli_* and fs_pat_* tokens
 */
export async function POST(request: NextRequest) {
  try {
    // Check CLI version
    const versionError = checkCliVersion(request);
    if (versionError) return versionError;

    // Validate access token (CLI or PAT)
    const auth = await validateAccessToken(request);
    if (!auth?.userId) {
      return NextResponse.json(
        { error: 'unauthorized', message: 'Not authenticated' },
        { status: 401 },
      );
    }

    // Parse request body
    const parsedBody = CreateSiteRequestSchema.safeParse(await request.json());
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: 'invalid_request', message: 'Invalid request body' },
        { status: 400 },
      );
    }

    const { projectName, overwrite = false } = parsedBody.data;

    const validation = validateSiteName(projectName);
    if (!validation.ok) {
      return NextResponse.json(
        { error: 'invalid_project_name', message: validation.error },
        { status: 400 },
      );
    }
    const siteName = validation.name;

    // Check if site already exists (exact, case-sensitive match).
    const existingSite = await prisma.site.findFirst({
      where: {
        userId: auth.userId,
        projectName: siteName,
      },
      include: {
        installationRepository: { select: { repositoryFullName: true } },
      },
    });

    if (existingSite && !overwrite) {
      return NextResponse.json(
        {
          error: 'site_exists',
          message: `A site named '${siteName}' already exists.`,
        },
        { status: 409 },
      );
    }

    // Overwriting empties the site, and the publish that follows would be
    // undone by the next GitHub sync (see github-sync-guard).
    if (existingSite && overwrite) {
      const conflict = githubSyncConflict(request, {
        ghRepository: existingSite.ghRepository ?? null,
        installationRepositoryId: existingSite.installationRepositoryId ?? null,
        installationRepository: existingSite.installationRepository ?? null,
      });
      if (conflict) return conflict;
    }

    // Get user info for URL generation and email
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { username: true, email: true, name: true },
    });

    if (!user) {
      return NextResponse.json(
        { error: 'user_not_found', message: 'User not found' },
        { status: 404 },
      );
    }

    const username = user.username;
    if (!username) {
      return NextResponse.json(
        { error: 'no_username', message: 'User has no username set' },
        { status: 400 },
      );
    }

    const isNewSite = !existingSite || !overwrite;

    let site;

    if (existingSite && overwrite) {
      // Delete existing blobs and Typesense collection
      await prisma.blob.deleteMany({
        where: { siteId: existingSite.id },
      });
      await deleteSiteCollection(existingSite.id);

      // Update existing site
      site = await prisma.site.update({
        where: { id: existingSite.id },
        data: {
          updatedAt: new Date(),
        },
        select: {
          id: true,
          projectName: true,
          subdomain: true,
          customDomain: true,
          userId: true,
          createdAt: true,
        },
      });
    } else {
      const subdomain = await ensureUniqueSubdomain(
        buildSubdomain(siteName, username),
        (candidate) =>
          prisma.site
            .findFirst({
              where: { subdomain: candidate },
              select: { id: true },
            })
            .then(Boolean),
      );
      if (!(await siteCreateAllowed(auth.userId))) {
        return NextResponse.json(
          { error: 'rate_limited', message: SITE_CREATE_LIMIT_MESSAGE },
          { status: 429 },
        );
      }
      site = await prisma.site.create({
        data: {
          projectName: siteName,
          subdomain,
          userId: auth.userId,
          configJson: SITE_CONFIG_DEFAULTS,
        },
        select: {
          id: true,
          projectName: true,
          subdomain: true,
          customDomain: true,
          userId: true,
          createdAt: true,
        },
      });
    }

    // Generate site URL (prefer custom domain for premium sites)
    const siteUrl = site.customDomain
      ? `https://${site.customDomain}`
      : `https://${site.subdomain}.${process.env.NEXT_PUBLIC_SITE_DOMAIN}`;

    await createSiteCollection(site.id);

    if (isNewSite) {
      await reconcileAfterSiteChange(auth.userId, site.id);
      await startedPublishing(auth.userId);
    }

    // Send site-created email for new sites
    if (isNewSite && user.email) {
      const userName = user.name?.split(' ')[0] || 'there';
      await sendEmail({
        to: user.email,
        subject: `Your site "${siteName}" is live!`,
        react: SiteCreatedEmail({
          userName,
          siteUrl,
          projectName: siteName,
        }),
      });
    }

    const response: CreateSiteResponse = {
      site: {
        id: site.id,
        projectName: site.projectName,
        url: siteUrl,
        userId: site.userId,
        createdAt: site.createdAt.toISOString(),
      },
    };

    const posthog = PostHogClient();
    const { client_type, client_version } = getClientInfo(request);
    posthog.capture({
      distinctId: auth.userId,
      event: 'site_created',
      properties: { siteId: site.id, client_type, client_version, overwrite },
    });
    await posthog.shutdown();

    return NextResponse.json(response, {
      status: existingSite && overwrite ? 200 : 201,
    });
  } catch (error) {
    console.error('Error creating site:', error);
    const posthog = PostHogClient();
    const { client_type, client_version } = getClientInfo(request);
    posthog.captureException(error, 'system', {
      route: 'POST /api/sites',
      client_type,
      client_version,
    });
    await posthog.shutdown();
    return NextResponse.json(
      { error: 'internal_error', message: 'Failed to create site' },
      { status: 500 },
    );
  }
}

/**
 * GET /api/sites
 * List all sites for the authenticated user
 */
export async function GET(request: NextRequest) {
  try {
    // Check CLI version
    const versionError = checkCliVersion(request);
    if (versionError) return versionError;

    // Validate access token (CLI or PAT)
    const auth = await validateAccessToken(request);
    if (!auth?.userId) {
      return NextResponse.json(
        { error: 'unauthorized', message: 'Not authenticated' },
        { status: 401 },
      );
    }

    // Shared sites are opt-in: released CLIs resolve site names from this list.
    const query = ListSitesQuerySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    if (!query.success) {
      return NextResponse.json(
        { error: 'bad_request', error_description: query.error.message },
        { status: 400 },
      );
    }
    const includeShared = query.data.includeShared === 'true';

    // Get user info for URL generation
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { username: true },
    });

    if (!user) {
      return NextResponse.json(
        { error: 'user_not_found', message: 'User not found' },
        { status: 404 },
      );
    }

    const username = user.username;

    // Fetch all sites for the user
    const sites = await prisma.site.findMany({
      where: {
        previewPrNumber: null,
        ...(includeShared
          ? {
              OR: [
                { userId: auth.userId },
                // Only publishing roles; lapsed sites are dropped below.
                {
                  members: {
                    some: {
                      userId: auth.userId,
                      role: { in: [...PUBLISH_ROLES] },
                    },
                  },
                },
              ],
            }
          : { userId: auth.userId }),
      },
      select: {
        ...siteAuthzSelect(auth.userId),
        user: { select: { username: true } },
        id: true,
        projectName: true,
        subdomain: true,
        customDomain: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: { blobs: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // Keep owned sites and shared sites the caller may publish to right now
    // (drops lapsed plans and any non-publishing row).
    const formattedSites = sites.flatMap((site) => {
      const access = siteRole(auth.userId, site);
      if (!access || access === 'lapsed' || !roleAllows(access, 'publish'))
        return [];
      return [
        {
          id: site.id,
          projectName: site.projectName,
          subdomain: site.subdomain,
          url: site.customDomain
            ? `https://${site.customDomain}`
            : `https://${site.subdomain}.${process.env.NEXT_PUBLIC_SITE_DOMAIN}`,
          fileCount: site._count.blobs,
          updatedAt: site.updatedAt.toISOString(),
          createdAt: site.createdAt.toISOString(),
          role: restRole(access),
          access,
          owner: { username: site.user.username },
        },
      ];
    });

    const response: ListSitesResponse = {
      sites: formattedSites,
      total: formattedSites.length,
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error('Error listing sites:', error);
    const posthog = PostHogClient();
    const { client_type, client_version } = getClientInfo(request);
    posthog.captureException(error, 'system', {
      route: 'GET /api/sites',
      client_type,
      client_version,
    });
    await posthog.shutdown();
    return NextResponse.json(
      { error: 'internal_error', message: 'Failed to list sites' },
      { status: 500 },
    );
  }
}
