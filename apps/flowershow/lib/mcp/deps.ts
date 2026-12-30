import {
  type CreateSiteResponse,
  GITHUB_SYNC_OVERWRITE_HEADER,
} from '@flowershow/api-contract';
import { createHmac } from 'node:crypto';
import { Prisma } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { revalidateTag } from 'next/cache';
import { NextRequest } from 'next/server';
import { DELETE as siteDELETE } from '@/app/api/sites/id/[siteId]/route';
import { GET as statusGET } from '@/app/api/sites/id/[siteId]/status/route';
import { POST as syncPOST } from '@/app/api/sites/id/[siteId]/sync/route';
import { POST as createSitePOST } from '@/app/api/sites/route';
import { env } from '@/env.mjs';
import { isLiveSiteStatus } from '@/lib/account-plans';
import { hashIp } from '@/lib/anon-rate-limit';
import { createAnonSite } from '@/lib/anon-site';
import { verifySiteClaimToken } from '@/lib/anonymous-user';
import { claimAnonSite } from '@/lib/claim-anon-site';
import { fetchFile, getContentType } from '@/lib/content-store';
import PostHogClient from '@/lib/server-posthog';
import {
  PREMIUM_REQUIRED,
  PREMIUM_REQUIRED_MESSAGE,
  PUBLISH_ROLES,
  isSiteOwner,
  restRole,
  roleAllows,
  siteAuthzSelect,
  siteRole,
} from '@/lib/site-authz';
import { loadServerFileState } from '@/lib/site-file-state';
import { siteApiUrl } from '@/lib/site-host';
import prisma from '@/server/db';
import { markMcpInternal } from './internal-request';
import {
  type AnonCaller,
  checkAnonCreateLimits,
  checkAnonUpdateLimit,
  MCP_ANON_LIMITS,
  reportGlobalLimitReached,
  signInHint,
} from './limits';
import {
  ApiError,
  type PublishCredential,
  PublishError,
  pageName,
} from './publish';
import { type McpDeps, READ_FILE_MAX_BYTES } from './server';

/**
 * Rate-limit key for anonymous sites created through MCP. Chat apps (claude.ai,
 * ChatGPT) call from their own cloud IPs, so MCP has one global hourly bucket
 * (MCP_ANON_HOURLY_LIMIT) as a backstop, alongside the ANON_PUBLISH_DISABLED
 * kill switch; per-caller and per-IP limits come first (lib/mcp/limits.ts).
 */
export const MCP_ANON_BUCKET = 'mcp:anonymous';
const DEFAULT_MCP_ANON_HOURLY_LIMIT = 100;

/**
 * A request to a REST route handler, called in-process. An anonymous site's
 * claim token travels as the bearer (exactly as the CLI sends it); a user the
 * MCP endpoint has already authenticated travels as an in-process marker
 * (lib/mcp/internal-request.ts), so OAuth access tokens are never forwarded.
 */
function internalRequest(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  credential: PublishCredential,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) {
  const request = new NextRequest(
    `https://${env.NEXT_PUBLIC_HOME_DOMAIN}${path}`,
    {
      method,
      headers: {
        ...('claimToken' in credential && {
          authorization: `Bearer ${credential.claimToken}`,
        }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...extraHeaders,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    },
  );
  return markMcpInternal(
    request,
    'userId' in credential ? { userId: credential.userId } : {},
  );
}

async function json<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error,
      data?.message ?? `HTTP ${res.status}`,
      data && typeof data === 'object' ? data : {},
    );
  }
  return data as T;
}

/**
 * Throw unless the user may publish to the site. Missing and someone else's
 * site get the same 404, so the tools can't be used to probe which sites
 * exist. A member of a lapsed site is told so (403 premium_required): they
 * already know the site exists.
 */
async function assertCanPublish(userId: string, siteId: string) {
  const site = await prisma.site.findUnique({
    where: { id: siteId },
    select: siteAuthzSelect(userId),
  });
  const role = siteRole(userId, site);
  if (role === 'lapsed') {
    throw new ApiError(403, PREMIUM_REQUIRED, PREMIUM_REQUIRED_MESSAGE);
  }
  if (!roleAllows(role, 'publish')) {
    throw new ApiError(
      404,
      'not_found',
      'Site not found among the sites you can edit. Use list-sites to see them.',
    );
  }
}

/**
 * How long the token from delete-site's first call is good for: time for the
 * user to answer, and to retry after a failed delete, without leaving a
 * declined delete open for long.
 */
export const DELETE_CONFIRM_TTL_SECONDS = 15 * 60;

/**
 * Key for delete-site's confirm tokens: derived with a label of its own, so
 * no other token signed with ANONYMOUS_JWT_SECRET (claim tokens, anonymous
 * ownership tokens) verifies as one, and none of these verifies as those.
 */
function deleteConfirmKey() {
  return createHmac('sha256', env.ANONYMOUS_JWT_SECRET)
    .update('mcp:delete-site-confirm')
    .digest();
}

/**
 * Proof that delete-site was first called without a token for this user and
 * site, so the model has been shown what would be deleted and told to ask.
 */
function signDeleteConfirm(userId: string, siteId: string): string {
  return jwt.sign({ siteId }, deleteConfirmKey(), {
    algorithm: 'HS256',
    subject: userId,
    expiresIn: DELETE_CONFIRM_TTL_SECONDS,
  });
}

function isDeleteConfirmed(
  token: string,
  userId: string,
  siteId: string,
): boolean {
  try {
    const claims = jwt.verify(token, deleteConfirmKey(), {
      algorithms: ['HS256'],
      subject: userId,
    });
    return typeof claims === 'object' && claims.siteId === siteId;
  } catch {
    return false;
  }
}

/** Site name to try on the nth attempt after a clash: "name", "name-2", ... "name-5", then a random suffix. */
function nthName(name: string, attempt: number): string {
  if (attempt === 1) return name;
  if (attempt < 6) return `${name}-${attempt}`;
  return `${name}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Pages a site's name is taken from, in order of preference. */
const HOME_PAGES = ['index.md', 'index.html', 'index.htm', 'README.md'];

/**
 * Rename a just-claimed anonymous site (random name, e.g. "qjgzkm9g") after
 * its home page's first heading or title, as `publish` names new account
 * sites, so list-sites shows it under a readable name. Only the name changes:
 * the URL comes from the subdomain, which is frozen at creation (ADR-0011).
 * On a name clash in the account, tries "name-2", "name-3", ...; with no
 * usable heading the site keeps its name.
 */
async function nameAfterHomePage(userId: string, siteId: string) {
  const pages = await prisma.blob.findMany({
    where: { siteId, path: { in: HOME_PAGES } },
    select: { path: true, size: true },
  });
  pages.sort((a, b) => HOME_PAGES.indexOf(a.path) - HOME_PAGES.indexOf(b.path));
  let name: string | null = null;
  for (const page of pages) {
    if (page.size > READ_FILE_MAX_BYTES) continue;
    const text = await fetchFile({ projectId: siteId, path: page.path });
    name = text === null ? null : pageName(page.path, text);
    if (name) break;
  }
  if (!name) return;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await prisma.site.updateMany({
        where: { id: siteId, userId },
        data: { projectName: nthName(name, attempt) },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        continue;
      }
      throw err;
    }
    // The name is the site title's fallback (resolveSiteName); same tag as renameSite.
    revalidateTag(siteId);
    return;
  }
}

/** Content types read-file returns as text (Markdown, HTML, CSS, JSON, YAML, SVG, ...). */
const TEXT_CONTENT_TYPE = /^text\/|[/+](json|xml|yaml|toml|x-ndjson|x-subrip)$/;

/**
 * Production dependencies for the MCP tools. Sync and status call the
 * existing route handlers in-process, so MCP gets exactly the same auth
 * (claim-token or account-token), limits and expiry checks as the CLI.
 * `caller` identifies an anonymous caller for the per-caller limits.
 */
export function realMcpDeps(caller?: AnonCaller): McpDeps {
  return {
    async createAnonSite() {
      if (caller && (await checkAnonCreateLimits(caller))) {
        throw new PublishError(
          `You have published too many new anonymous sites in the last hour. To change a site published earlier in this conversation, call publish with its siteId and claimToken; otherwise try again later. ${signInHint()}`,
        );
      }
      // 0 disables anonymous publishing through MCP; unset or invalid uses the default.
      const configured = Number.parseInt(env.MCP_ANON_HOURLY_LIMIT ?? '', 10);
      const limit = Number.isNaN(configured)
        ? DEFAULT_MCP_ANON_HOURLY_LIMIT
        : configured;
      const result = await createAnonSite({
        bucket: hashIp(MCP_ANON_BUCKET),
        limit,
        rateLimitedMessage: `Too many anonymous sites have been published recently. Try again later. ${signInHint()}`,
      });
      if (!result.ok) {
        if (result.status === 429) {
          if (limit > 0) {
            await reportGlobalLimitReached(limit).catch((err) =>
              console.error('MCP limit alert failed:', err),
            );
          }
          throw new PublishError(result.message);
        }
        throw new ApiError(result.status, result.error, result.message);
      }
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: result.site.siteId,
        event: 'anon_site_created',
        properties: { site_id: result.site.siteId, source: 'mcp' },
      });
      await posthog.shutdown();
      return result.site;
    },

    async createUserSite(userId, name) {
      // Never overwrite: on a name clash, try "name-2", "name-3", ...
      for (let attempt = 1; attempt <= 6; attempt++) {
        const res = await createSitePOST(
          internalRequest(
            'POST',
            '/api/sites',
            { userId },
            { projectName: nthName(name, attempt) },
          ),
        );
        if (res.status === 409) continue;
        const { site } = await json<CreateSiteResponse>(res);
        return { siteId: site.id, liveUrl: site.url };
      }
      throw new ApiError(
        409,
        'site_exists',
        'A site with that name already exists.',
      );
    },

    async sync(siteId, files, credential, options) {
      // Per-site limit on anonymous publishes. Only for a claim token that is
      // genuinely for this site, so nobody can use up another site's budget.
      // A dry run changes nothing, so it doesn't count.
      if (
        !options.dryRun &&
        'claimToken' in credential &&
        verifySiteClaimToken(credential.claimToken)?.siteId === siteId &&
        !(await checkAnonUpdateLimit(siteId))
      ) {
        throw new PublishError(
          `This site has been published more than ${MCP_ANON_LIMITS.perSiteUpdates} times in the last hour. Try again later. ${signInHint()}`,
        );
      }
      const res = await syncPOST(
        internalRequest(
          'POST',
          `/api/sites/id/${encodeURIComponent(siteId)}/sync${options.dryRun ? '?dryRun=true' : ''}`,
          credential,
          { files, mode: options.mode, delete: options.delete },
          options.overwriteGithubSync
            ? { [GITHUB_SYNC_OVERWRITE_HEADER]: 'true' }
            : {},
        ),
        { params: Promise.resolve({ siteId }) },
      );
      return json(res);
    },

    async upload(url, bytes, contentType, publishId) {
      const res = await fetch(url, {
        method: 'PUT',
        body: new Blob([new Uint8Array(bytes)]),
        headers: {
          'content-type': contentType,
          ...(publishId && { 'x-amz-meta-publish-id': publishId }),
        },
      });
      if (!res.ok)
        throw new ApiError(res.status, 'upload_failed', 'Upload failed');
    },

    async status(siteId, credential, publishId) {
      const res = await statusGET(
        internalRequest(
          'GET',
          `/api/sites/id/${encodeURIComponent(siteId)}/status?publishId=${encodeURIComponent(publishId)}`,
          credential,
        ),
        { params: Promise.resolve({ siteId }) },
      );
      return json(res);
    },

    async siteUrl(siteId) {
      const site = await prisma.site.findUnique({
        where: { id: siteId },
        select: {
          projectName: true,
          customDomain: true,
          customDomainLiveAt: true,
          subdomain: true,
          user: { select: { username: true } },
        },
      });
      if (!site) throw new ApiError(404, 'not_found', 'Site not found');
      return siteApiUrl(site);
    },

    async listSites(userId) {
      const sites = await prisma.site.findMany({
        // Only publishing roles; lapsed sites are dropped below.
        where: {
          OR: [
            { userId },
            {
              members: {
                some: { userId, role: { in: [...PUBLISH_ROLES] } },
              },
            },
          ],
        },
        orderBy: { updatedAt: 'desc' },
        select: {
          ...siteAuthzSelect(userId),
          id: true,
          projectName: true,
          customDomain: true,
          customDomainLiveAt: true,
          subdomain: true,
          user: { select: { username: true } },
          publishes: {
            orderBy: { startedAt: 'desc' },
            take: 1,
            select: { startedAt: true },
          },
        },
      });
      return sites.flatMap((s) => {
        const access = siteRole(userId, s);
        if (!access || access === 'lapsed' || !roleAllows(access, 'publish')) {
          return [];
        }
        return [
          {
            siteId: s.id,
            name: s.projectName,
            url: siteApiUrl(s),
            lastPublishedAt: s.publishes[0]?.startedAt.toISOString() ?? null,
            role: restRole(access),
            access,
            owner: s.user.username,
          },
        ];
      });
    },

    async listFiles(userId, siteId) {
      await assertCanPublish(userId, siteId);
      // Same view of the site as the sync route diffs against.
      const { existingBlobs } = await loadServerFileState(siteId);
      return existingBlobs
        .map((b) => ({
          path: b.path,
          size: b.size,
          updatedAt: b.updatedAt.toISOString(),
        }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },

    async readFile(userId, siteId, path) {
      await assertCanPublish(userId, siteId);
      const notFound = new ApiError(
        404,
        'not_found',
        `There is no file ${JSON.stringify(path)} on this site. Use list-files to see its paths.`,
      );
      // Only paths the site has: never fetch an arbitrary storage key.
      const { existingBlobs } = await loadServerFileState(siteId);
      const blob = existingBlobs.find((b) => b.path === path);
      if (!blob) throw notFound;
      const type = getContentType(path.split('.').pop() ?? '');
      if (!TEXT_CONTENT_TYPE.test(type)) {
        throw new ApiError(
          415,
          'not_text',
          `${path} is not a text file (${type}); read-file returns text files only.`,
        );
      }
      if (blob.size > READ_FILE_MAX_BYTES) {
        throw new ApiError(
          413,
          'too_large',
          `${path} is ${Math.ceil(blob.size / 1024)} KB; read-file returns files up to ${READ_FILE_MAX_BYTES / 1024} KB. For bigger files, use the Flowershow CLI (fl).`,
        );
      }
      const content = await fetchFile({ projectId: siteId, path });
      if (content === null) throw notFound;
      return content;
    },

    async claimSite(userId, siteId, claimToken) {
      // Check the token is for this site before touching the database.
      const claim = verifySiteClaimToken(claimToken);
      if (!claim || claim.siteId !== siteId) {
        throw new ApiError(
          403,
          'forbidden',
          'This claimToken is not valid for this site.',
        );
      }
      const result = await claimAnonSite({ siteId, userId, claimToken });
      if (!result.ok) {
        const message =
          result.status === 409
            ? 'This site has already been added to a Flowershow account. If it is yours, find it with list-sites.'
            : result.status === 410
              ? 'This anonymous site has expired and can no longer be kept. Publish again to create a new site.'
              : result.status === 404
                ? 'Site not found.'
                : 'This claimToken is not valid for this site.';
        throw new ApiError(result.status, 'claim_failed', message);
      }
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: userId,
        event: 'anon_claim_completed',
        properties: { site_id: siteId, claim_method: 'mcp' },
      });
      await posthog.shutdown();
      // A failed rename must not fail the claim: the site is already the user's.
      await nameAfterHomePage(userId, siteId).catch((err) =>
        console.error('Naming the claimed site failed:', err),
      );
      const site = await prisma.site.findUnique({
        where: { id: siteId },
        select: {
          id: true,
          projectName: true,
          customDomain: true,
          customDomainLiveAt: true,
          subdomain: true,
          user: { select: { username: true } },
        },
      });
      if (!site) throw new ApiError(404, 'not_found', 'Site not found.');
      return { siteId: site.id, name: site.projectName, url: siteApiUrl(site) };
    },

    async deleteSite(userId, siteId, confirmToken) {
      const site = await prisma.site.findUnique({
        where: { id: siteId },
        select: {
          id: true,
          userId: true,
          projectName: true,
          customDomain: true,
          customDomainLiveAt: true,
          subdomain: true,
          user: { select: { username: true } },
          subscription: { select: { status: true } },
          _count: {
            select: {
              members: true,
              invites: { where: { expiresAt: { gt: new Date() } } },
            },
          },
        },
      });
      // Same answer for a missing site, someone else's and an unclaimed
      // anonymous one, so the tool can't be used to probe which sites exist.
      if (!site || !isSiteOwner(userId, site)) {
        throw new ApiError(
          404,
          'not_found',
          'Site not found among the sites you own. Only the owner of a site can delete it. Use list-sites to see your sites.',
        );
      }
      // The dashboard cancels a live subscription before deleting (see
      // delete-site-form.tsx); the DELETE route does not, so the site would
      // keep billing.
      const reasons = [
        site.customDomain && 'a custom domain',
        site.subscription &&
          isLiveSiteStatus(site.subscription.status) &&
          'a paid subscription',
        site._count.members + site._count.invites > 0 && 'people invited to it',
      ].filter((reason) => typeof reason === 'string');
      // The name is the user's own text: quoted, so it reads as data.
      const name = JSON.stringify(site.projectName);
      if (reasons.length) {
        throw new ApiError(
          409,
          'use_dashboard',
          `${name} has ${reasons.join(' and ')}, so it can't be deleted from here. Nothing was deleted. The user can delete it in the Flowershow dashboard: https://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/site/${site.id}/settings#danger`,
        );
      }
      // Same view of the site as list-files.
      const { existingBlobs } = await loadServerFileState(siteId);
      const summary = {
        siteId: site.id,
        name: site.projectName,
        url: siteApiUrl(site),
        fileCount: existingBlobs.length,
      };
      if (!confirmToken || !isDeleteConfirmed(confirmToken, userId, siteId)) {
        return {
          ...summary,
          deleted: false,
          confirmToken: signDeleteConfirm(userId, siteId),
        };
      }
      // The route checks ownership again and is the one place that deletes.
      const res = await siteDELETE(
        internalRequest(
          'DELETE',
          `/api/sites/id/${encodeURIComponent(siteId)}`,
          { userId },
        ),
        { params: Promise.resolve({ siteId }) },
      );
      // The route removes the files before the site itself.
      if (res.status >= 500) {
        throw new ApiError(
          res.status,
          'delete_unfinished',
          `Deleting ${name} did not finish: some or all of its files may already be gone, but the site is still there. Call delete-site again with the same siteId and confirmToken to finish.`,
        );
      }
      await json(res);
      return { ...summary, deleted: true };
    },

    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
