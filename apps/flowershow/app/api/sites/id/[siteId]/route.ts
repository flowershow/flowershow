import { isSiteOwner, siteAuthzSelect, siteRole } from '@/lib/site-authz';
import { siteAccessDenied } from '@/lib/site-auth';
import type {
  DeleteSiteResponse,
  GetSiteResponse,
} from '@flowershow/api-contract';
import { type NextRequest, NextResponse } from 'next/server';
import { annotationSettingsFor } from '@/lib/annotations/server';
import type { SiteConfig } from '@/components/types';
import {
  checkCliVersion,
  getClientInfo,
  validateAccessToken,
} from '@/lib/cli-auth';
import { SITE_CONFIG_DEFAULTS } from '@/lib/site-config';
import { deleteProject } from '@/lib/content-store';
import { setSiteRestricted } from '@/lib/restricted-site-markers';
import { removeDomainAndVariantFromVercelProject } from '@/lib/domains';
import PostHogClient from '@/lib/server-posthog';
import { deleteSiteCollection } from '@/lib/typesense';
import { env } from '@/env.mjs';
import prisma from '@/server/db';

/**
 * GET /api/sites/id/:siteId
 * Get details for a specific site
 */
export async function GET(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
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

    const { siteId } = await props.params;

    // Fetch site
    const site = await prisma.site.findUnique({
      where: { id: siteId },
      select: {
        id: true,
        projectName: true,
        ghRepository: true,
        ghBranch: true,
        customDomain: true,
        subdomain: true,
        rootDir: true,
        privacyMode: true,
        configJson: true,
        createdAt: true,
        updatedAt: true,
        ...siteAuthzSelect(auth.userId),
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

    if (!site) {
      return NextResponse.json(
        { error: 'not_found', message: 'Site not found' },
        { status: 404 },
      );
    }

    // Check access (owner, or editor on a Premium site)
    const denied = siteAccessDenied(siteRole(auth.userId, site));
    if (denied) return denied;

    const annotationSettings = await annotationSettingsFor(prisma, site);

    // Calculate total size
    const totalSize = site.blobs.reduce((sum, blob) => sum + blob.size, 0);

    // Determine site URL
    const siteUrl = site.customDomain
      ? `https://${site.customDomain}`
      : `https://${site.subdomain}.${process.env.NEXT_PUBLIC_SITE_DOMAIN}`;

    const siteConfigJson = (site.configJson ?? {}) as unknown as SiteConfig &
      typeof SITE_CONFIG_DEFAULTS;

    const response: GetSiteResponse = {
      site: {
        id: site.id,
        projectName: site.projectName,
        ghRepository: site.ghRepository,
        ghBranch: site.ghBranch,
        customDomain: site.customDomain,
        subdomain: site.subdomain,
        rootDir: site.rootDir,
        plan: site.plan,
        privacyMode: site.privacyMode,
        showComments: siteConfigJson.showComments,
        enableSearch: siteConfigJson.enableSearch,
        showSidebar: siteConfigJson.showSidebar,
        syntaxMode: siteConfigJson.syntaxMode,
        ...annotationSettings,
        url: siteUrl,
        fileCount: site._count.blobs,
        totalSize,
        updatedAt: site.updatedAt.toISOString(),
        createdAt: site.createdAt.toISOString(),
      },
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error('Error fetching site:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'GET /api/sites/id/[siteId]',
    });
    await posthog.shutdown();
    return NextResponse.json(
      { error: 'internal_error', message: 'Failed to fetch site' },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/sites/id/:siteId
 * Delete a site and all its content
 */
export async function DELETE(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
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

    const { siteId } = await props.params;

    // Fetch site
    const site = await prisma.site.findUnique({
      where: { id: siteId },
      select: {
        id: true,
        userId: true,
        customDomain: true,
        _count: {
          select: { blobs: true },
        },
      },
    });

    if (!site) {
      return NextResponse.json(
        { error: 'not_found', message: 'Site not found' },
        { status: 404 },
      );
    }

    // Check ownership
    if (!isSiteOwner(auth.userId, site)) {
      return NextResponse.json(
        { error: 'forbidden', message: 'You do not have access to this site' },
        { status: 403 },
      );
    }

    const deletedFiles = site._count.blobs;

    // Delete from R2 storage
    try {
      await deleteProject(siteId);
    } catch (storageError) {
      console.error('Error deleting from storage:', storageError);
      const posthog = PostHogClient();
      posthog.captureException(storageError, 'system', {
        route: 'DELETE /api/sites/id/[siteId]',
        siteId,
        operation: 'delete_from_r2',
      });
      await posthog.shutdown();
      // Continue with database deletion even if storage deletion fails
    }

    // Delete Typesense search collection
    try {
      await deleteSiteCollection(siteId);
    } catch (typesenseError) {
      console.error('Error deleting Typesense collection:', typesenseError);
      // Continue with database deletion even if Typesense deletion fails
    }

    // Delete from database (cascades to blobs)
    await prisma.site.delete({
      where: { id: siteId },
    });

    // Best effort: a leftover marker only 404s files of a site that no longer exists.
    try {
      await setSiteRestricted(siteId, false);
    } catch (markerError) {
      console.error('Error deleting restricted-site marker:', markerError);
    }

    if (site.customDomain && env.NEXT_PUBLIC_VERCEL_ENV === 'production') {
      try {
        await removeDomainAndVariantFromVercelProject(site.customDomain);
      } catch (domainError) {
        console.error('Error removing custom domain from Vercel:', domainError);
      }
    }

    const posthogDel = PostHogClient();
    const { client_type, client_version } = getClientInfo(request);
    posthogDel.capture({
      distinctId: auth.userId,
      event: 'site_deleted',
      properties: {
        siteId,
        client_type,
        client_version,
        deleted_files: deletedFiles,
      },
    });
    await posthogDel.shutdown();

    const response: DeleteSiteResponse = {
      success: true,
      message: 'Site deleted successfully',
      deletedFiles,
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error('Error deleting site:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: 'DELETE /api/sites/id/[siteId]',
    });
    await posthog.shutdown();
    return NextResponse.json(
      { error: 'internal_error', message: 'Failed to delete site' },
      { status: 500 },
    );
  }
}
