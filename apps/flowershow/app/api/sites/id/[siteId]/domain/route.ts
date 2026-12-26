import {
  SetSiteDomainRequestSchema,
  type SiteDomain,
  type UpgradeRequiredError,
} from '@flowershow/api-contract';
import { revalidateTag } from 'next/cache';
import { type NextRequest, NextResponse } from 'next/server';
import { env } from '@/env.mjs';
import {
  checkCliVersion,
  getClientInfo,
  validateAccessToken,
} from '@/lib/cli-auth';
import {
  describeSiteDomain,
  removeCustomDomain,
  type SetDomainErrorCode,
  setCustomDomain,
} from '@/lib/custom-domain';
import PostHogClient from '@/lib/server-posthog';
import { siteAccessDenied } from '@/lib/site-auth';
import { isSiteOwner, siteAuthzSelect, siteRole } from '@/lib/site-authz';
import prisma from '@/server/db';

// Setting a domain can take several slow calls to Vercel.
export const maxDuration = 60;

type Props = { params: Promise<{ siteId: string }> };

const errorJson = (status: number, error: string, message: string) =>
  NextResponse.json({ error, message }, { status });

const ERROR_STATUS: Record<SetDomainErrorCode, number> = {
  invalid_domain: 400,
  premium_required: 403,
  domain_in_use: 409,
  domain_busy: 409,
  domain_refused: 502,
};

const loadSite = (siteId: string, userId: string) =>
  prisma.site.findUnique({
    where: { id: siteId },
    select: {
      id: true,
      subdomain: true,
      customDomain: true,
      customDomainLiveAt: true,
      previewPrNumber: true,
      ...siteAuthzSelect(userId),
    },
  });

type LoadedSite = NonNullable<Awaited<ReturnType<typeof loadSite>>>;

/**
 * Run `handler` for a caller who may do `need` on the site. Reading takes a
 * publishing role; changing the domain is for the owner only, as in the
 * dashboard.
 */
async function withSite(
  request: NextRequest,
  props: Props,
  need: 'read' | 'change',
  handler: (site: LoadedSite, userId: string) => Promise<NextResponse>,
): Promise<NextResponse> {
  try {
    const versionError = checkCliVersion(request);
    if (versionError) return versionError;

    const auth = await validateAccessToken(request);
    if (!auth?.userId) {
      return errorJson(401, 'unauthorized', 'Not authenticated');
    }
    const { siteId } = await props.params;
    const site = await loadSite(siteId, auth.userId);
    // A pull request preview keeps its own address, and goes away by itself.
    if (!site || site.previewPrNumber != null) {
      return errorJson(404, 'not_found', 'Site not found');
    }

    const denied = siteAccessDenied(siteRole(auth.userId, site));
    if (denied) return denied;
    if (need === 'change' && !isSiteOwner(auth.userId, site)) {
      return errorJson(
        403,
        'forbidden',
        'Only the site owner can change its custom domain',
      );
    }
    return await handler(site, auth.userId);
  } catch (error) {
    console.error('Error handling a site custom domain:', error);
    const posthog = PostHogClient();
    posthog.captureException(error, 'system', {
      route: `${request.method} /api/sites/id/[siteId]/domain`,
      ...getClientInfo(request),
    });
    await posthog.shutdown();
    return errorJson(
      500,
      'internal_error',
      'Something went wrong with this custom domain request',
    );
  }
}

async function changed(
  request: NextRequest,
  siteId: string,
  userId: string,
  newValue: 'set' | 'removed',
): Promise<NextResponse> {
  revalidateTag(siteId);
  const posthog = PostHogClient();
  posthog.capture({
    distinctId: userId,
    event: 'site_settings_changed',
    properties: {
      siteId,
      setting: 'customDomain',
      new_value: newValue,
      ...getClientInfo(request),
    },
  });
  await posthog.shutdown();

  const site = await loadSite(siteId, userId);
  if (!site) return errorJson(404, 'not_found', 'Site not found');
  return statusJson(await describeSiteDomain(site));
}

const statusJson = (body: SiteDomain) =>
  NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });

/** GET /api/sites/id/:siteId/domain */
export async function GET(request: NextRequest, props: Props) {
  return withSite(request, props, 'read', async (site) =>
    statusJson(await describeSiteDomain(site)),
  );
}

/** PUT /api/sites/id/:siteId/domain { domain } */
export async function PUT(request: NextRequest, props: Props) {
  return withSite(request, props, 'change', async (site, userId) => {
    const parsed = SetSiteDomainRequestSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: 'invalid_request',
          error_description: parsed.error.message,
          message: 'Send JSON with the domain, e.g. {"domain":"example.com"}',
        },
        { status: 400 },
      );
    }

    const result = await setCustomDomain(site, parsed.data.domain);
    if (!result.ok) {
      if (result.code === 'premium_required') {
        return NextResponse.json(
          {
            error: 'premium_required',
            message: `${result.message}. This site is on the Free plan.`,
            upgradeUrl: `https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/site/${site.id}/settings#billing`,
          } satisfies UpgradeRequiredError,
          { status: ERROR_STATUS.premium_required },
        );
      }
      return errorJson(ERROR_STATUS[result.code], result.code, result.message);
    }
    return changed(request, site.id, userId, 'set');
  });
}

/** DELETE /api/sites/id/:siteId/domain */
export async function DELETE(request: NextRequest, props: Props) {
  return withSite(request, props, 'change', async (site, userId) => {
    await removeCustomDomain(site);
    return changed(request, site.id, userId, 'removed');
  });
}
