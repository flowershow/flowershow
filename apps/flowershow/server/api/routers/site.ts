import {
  canAdminSite,
  canPublishToSite,
  isSiteOwner,
  siteAuthzSelect,
} from '@/lib/site-authz';
import {
  FILE_PAGE_EXTENSIONS,
  isConvertiblePath,
  isFilePagePath,
  isSiteChromeFile,
  isNotFoundPageFile,
  NOT_FOUND_PAGE_FILES,
  MARKDOWN_LIKE_EXTENSIONS,
  matchLinkTarget,
  SITE_CHROME_FILES,
  SKIPPED_BY_DEFAULT,
  tagIdentity,
} from '@flowershow/core';
import { randomUUID } from 'node:crypto';
import { Blob, Prisma, PrismaClient } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import bcrypt from 'bcryptjs';
import { revalidateTag } from 'next/cache';
import { z } from 'zod';
import type { SiteConfig } from '@/components/types';
import { SiteCreatedEmail } from '@/emails/site-created';
import { env } from '@/env.mjs';
import { ANONYMOUS_USER_ID, hashAnonymousUserId } from '@/lib/anonymous-user';
import {
  SITE_CREATE_LIMIT_MESSAGE,
  siteCreateAllowed,
} from '@/lib/site-create-limit';
import { isMembersOnly, isRestricted } from '@/lib/privacy-mode';
import { setSiteRestricted } from '@/lib/restricted-site-markers';
import { reconcileAfterSiteChange } from '@/lib/site-plans';
import { buildSiteTree } from '@/lib/build-site-tree';
import { triggerGitHubSyncWorkflow } from '@/lib/cloudflare-worker';
import {
  type ContentType,
  fetchDerivedMarkdown,
  fetchFile,
  generatePresignedUploadUrl,
} from '@/lib/content-store';
import { deleteRow } from '@/lib/delete-row';
import {
  deleteSiteContent,
  finishSiteDeletion,
} from '@/lib/delete-site-content';
import { pickBlobForSlug } from '@/lib/converted-blob';
import {
  CUSTOM_CSS_PATH,
  customCssVersion,
  usesGoogleFonts,
} from '@/lib/custom-css';
import { parseCardStyle } from '@/lib/social-card-style';
import {
  removeCustomDomain,
  type SetDomainErrorCode,
  setCustomDomain,
} from '@/lib/custom-domain';
import { sendEmail } from '@/lib/email';
import { getEntitlements } from '@/lib/entitlements';
import { checkRepoSource, normalizeRootDir } from '@/lib/github-site-source';
import { Feature, isFeatureEnabled } from '@/lib/feature-flags';
import { checkIfBranchExists } from '@/lib/github';
import { isEmoji } from '@/lib/is-emoji';
import { resolveAuthors } from '@/lib/listing/authors';
import { draftBlobIds, notDraftSql } from '@/lib/listing/draft-sql';
import type { ListingDb } from '@/lib/listing/query';
import { isDraft } from '@/lib/listing/rules';
import {
  type ChangelogBlobRow,
  dirOf,
  findChangelogFile,
  hasMarkdownInDir,
  isChangelogDirName,
  isChangelogFileName,
  normalizeDir,
  toChangelogEntries,
} from '@/lib/changelog';
import { filePageYieldsTo } from '@/lib/file-page';
import { resolveContentLink } from '@/lib/resolve-link';
import { startedPublishing } from '@/lib/new-account';
import { isSyncRunning } from '@/lib/running-sync';
import PostHogClient from '@/lib/server-posthog';
import {
  deepMerge,
  resolveSiteConfig,
  SITE_CONFIG_DEFAULTS,
  validateConfigPatch,
} from '@/lib/site-config';
import { buildSubdomain, ensureUniqueSubdomain } from '@/lib/site-subdomain';
import { createSiteCollection } from '@/lib/typesense';
import { extractWikiLinkTarget } from '@/lib/utils';
import {
  SITE_NAME_MAX_LENGTH,
  validateSiteName,
} from '@/lib/validate-site-name';
import { canPush, getPreviewAccess } from '@/lib/pr-previews/github';
import { endPreviews } from '@/lib/pr-previews/end-previews';
import {
  prPreviewSettingsSelect,
  prPreviewsBlocked,
} from '@/lib/pr-previews/settings';
import { siteCache } from '@/lib/site-cache';
import { readConfigFile } from '@/lib/site-config-file';
import {
  assertSiteAccess,
  hasSiteAccess,
  siteAccessSelect,
  siteGateSelect,
} from '@/lib/site-access';
import {
  createTRPCRouter,
  protectedProcedure,
  publicProcedure,
} from '@/server/api/trpc';
import type {
  FullSite,
  PageMetadata,
  SiteLookupResult,
} from '@/server/api/types';

import {
  fullSiteSchema,
  fullSiteSelect,
  SITE_UPDATE_KEY_ROLE,
  SiteUpdateKey,
  siteLookupResultSchema,
} from '@/server/api/types';

const asciiPrintableNoEdgeSpaces = new RegExp(
  '^(?=.{8,128}$)[!-~](?:[ -~]*[!-~])?$',
);

const fullSiteSelectWithTokenVersion = {
  ...fullSiteSelect,
  tokenVersion: true,
} satisfies Prisma.SiteSelect;

type SiteLookupRow = Prisma.SiteGetPayload<{
  select: typeof fullSiteSelectWithTokenVersion;
}>;

async function narrowSiteForCaller(
  site: SiteLookupRow | null,
  ctx: { session: { user?: { id: string } } | null; headers: Headers },
): Promise<SiteLookupResult | null> {
  if (!site) return null;
  const { tokenVersion, ...rest } = site;
  const access = await hasSiteAccess(
    { privacyMode: rest.privacyMode, tokenVersion, userId: rest.user.id },
    rest.id,
    ctx,
  );
  if (access) {
    // Visitors get only a hash of the anonymous owner's ID: enough for the
    // banner to recognise the owner's own browser.
    return {
      ...rest,
      anonymousOwnerId:
        rest.anonymousOwnerId && hashAnonymousUserId(rest.anonymousOwnerId),
    };
  }
  // No access to this restricted site: drop internal metadata, keep routing fields.
  const {
    ghRepository: _ghRepository,
    ghBranch: _ghBranch,
    rootDir: _rootDir,
    plan: _plan,
    giscusRepoId: _giscusRepoId,
    giscusCategoryId: _giscusCategoryId,
    installationRepository: _installationRepository,
    isTemporary: _isTemporary,
    expiresAt: _expiresAt,
    anonymousOwnerId: _anonymousOwnerId,
    ...anonymous
  } = rest;
  return anonymous;
}

/** The line in the publish history about files on the default skip list. */
function skippedNote(
  files: {
    path: string;
    changeType: string;
    status: string;
    error: string | null;
  }[],
): string | null {
  const deleted = files.filter(
    (f) => f.changeType === 'deleted' && f.status === 'success',
  );
  const skipped = files
    .filter((f) => f.error === SKIPPED_BY_DEFAULT)
    .map(({ path }) => ({
      path,
      removed: deleted.some(
        (f) =>
          f.path === path || (path.endsWith('/') && f.path.startsWith(path)),
      ),
    }))
    .sort(
      (a, b) =>
        Number(b.removed) - Number(a.removed) || a.path.localeCompare(b.path),
    );
  if (skipped.length === 0) return null;
  const names = skipped
    .slice(0, 5)
    .map((f) => (f.removed ? `${f.path} (removed from your site)` : f.path));
  const more = skipped.length - names.length;
  return `Skipped ${skipped.length} by default: ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
}

const DOMAIN_ERROR_TRPC_CODE = {
  invalid_domain: 'BAD_REQUEST',
  premium_required: 'FORBIDDEN',
  domain_in_use: 'CONFLICT',
  domain_busy: 'CONFLICT',
  domain_refused: 'INTERNAL_SERVER_ERROR',
} as const satisfies Record<SetDomainErrorCode, TRPCError['code']>;

export const siteRouter = createTRPCRouter({
  get: publicProcedure
    .input(
      z.object({
        username: z.string().min(1),
        projectName: z.string().min(1),
      }),
    )
    .output(siteLookupResultSchema.nullable())
    .query(async ({ ctx, input }): Promise<SiteLookupResult | null> => {
      const site = await ctx.db.site.findFirst({
        where: {
          AND: [
            { projectName: input.projectName },
            { user: { username: input.username } },
          ],
        },
        select: fullSiteSelectWithTokenVersion,
      });
      return narrowSiteForCaller(site, ctx);
    }),
  getAnonymous: publicProcedure
    .input(
      z.object({
        projectName: z.string().min(1),
      }),
    )
    .output(siteLookupResultSchema.nullable())
    .query(async ({ ctx, input }): Promise<SiteLookupResult | null> => {
      const site = await ctx.db.site.findFirst({
        where: {
          projectName: input.projectName,
          userId: ANONYMOUS_USER_ID,
          // Expired anonymous sites stop being served before the cleanup cron runs.
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: fullSiteSelectWithTokenVersion,
      });
      return narrowSiteForCaller(site, ctx);
    }),
  getByDomain: publicProcedure
    .input(z.object({ domain: z.string().min(1) }))
    .output(siteLookupResultSchema.nullable())
    .query(async ({ ctx, input }): Promise<SiteLookupResult | null> => {
      const site = await ctx.db.site.findFirst({
        where: {
          customDomain: input.domain,
        },
        select: fullSiteSelectWithTokenVersion,
      });
      return narrowSiteForCaller(site, ctx);
    }),
  getById: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .output(fullSiteSchema.nullable())
    .query(async ({ ctx, input }): Promise<FullSite | null> => {
      const uid = ctx.session.user.id;
      const site = await ctx.db.site.findUnique({
        where: { id: input.id },
        select: { ...fullSiteSelect, ...siteAuthzSelect(uid) },
      });
      // Publish, not admin: editors get the sensitive fields too (the History
      // page and header need `ghRepository`; REST already shows publishers the
      // same metadata). None is a secret or a setting they can change.
      if (!site || !canPublishToSite(uid, site)) return null;
      // Strip the authz-only fields so the output matches FullSite.
      const {
        members: _members,
        userId: _userId,
        planSource: _planSource,
        ...rest
      } = site;
      return rest;
    }),
  getMany: publicProcedure
    .input(z.object({ ids: z.array(z.string()) }))
    .output(z.array(siteLookupResultSchema))
    .query(async ({ ctx, input }): Promise<SiteLookupResult[]> => {
      if (input.ids.length === 0) {
        return [];
      }
      const sites = await ctx.db.site.findMany({
        where: { id: { in: input.ids } },
        select: fullSiteSelectWithTokenVersion,
        orderBy: { createdAt: 'desc' },
      });
      const narrowed = await Promise.all(
        sites.map((site) => narrowSiteForCaller(site, ctx)),
      );
      return narrowed.filter((site): site is SiteLookupResult => site !== null);
    }),
  getAll: protectedProcedure
    .output(z.array(fullSiteSchema))
    .query(async ({ ctx }): Promise<FullSite[]> => {
      if (ctx.session.user.role !== 'ADMIN') {
        throw new Error('Unauthorized');
      }
      return await ctx.db.site.findMany({
        where: { previewPrNumber: null },
        select: fullSiteSelect,
      });
    }),
  create: protectedProcedure
    .input(
      z.object({
        projectName: z.string().min(1).max(SITE_NAME_MAX_LENGTH),
      }),
    )
    .output(fullSiteSchema)
    .mutation(async ({ ctx, input }): Promise<FullSite> => {
      const validation = validateSiteName(input.projectName);
      if (!validation.ok) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: validation.error });
      }

      const projectName = await ensureUniqueProjectName(
        ctx.db,
        ctx.session.user.id,
        validation.name,
      );

      const creator = await ctx.db.user.findUnique({
        where: { id: ctx.session.user.id },
        select: { email: true, name: true, username: true },
      });

      const subdomain = await ensureUniqueSubdomain(
        buildSubdomain(projectName, creator?.username ?? ''),
        (candidate) =>
          ctx.db.site
            .findFirst({
              where: { subdomain: candidate },
              select: { id: true },
            })
            .then(Boolean),
      );

      if (!(await siteCreateAllowed(ctx.session.user.id))) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: SITE_CREATE_LIMIT_MESSAGE,
        });
      }

      const created = await ctx.db.site.create({
        data: {
          projectName,
          subdomain,
          user: { connect: { id: ctx.session.user.id } },
          configJson: SITE_CONFIG_DEFAULTS,
        },
      });

      await createSiteCollection(created.id);

      if (creator?.email) {
        const siteUrl = `https://${created.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;
        const userName = creator.name?.split(' ')[0] || 'there';
        await sendEmail({
          to: creator.email,
          subject: `Your site "${projectName}" is live!`,
          react: SiteCreatedEmail({ userName, siteUrl, projectName }),
        });
      }

      const posthog = await PostHogClient();
      posthog.capture({
        distinctId: created.userId ?? ctx.session.user.id,
        event: 'site_created',
        properties: { siteId: created.id, client_type: 'web', empty: true },
      });
      await posthog.shutdown();

      await reconcileAfterSiteChange(ctx.session.user.id, created.id);
      await startedPublishing(ctx.session.user.id);

      const fresh = await ctx.db.site.findUnique({
        where: { id: created.id },
        select: fullSiteSelect,
      });
      if (!fresh) {
        throw new Error('Site not found after creation');
      }
      return fresh;
    }),
  update: protectedProcedure
    .input(
      z.object({
        id: z.string().min(1),
        key: z.enum(SiteUpdateKey),
        value: z.string(),
      }),
    )
    .output(fullSiteSchema)
    .mutation(async ({ ctx, input }): Promise<FullSite> => {
      const { id, key, value } = input;

      const site = await ctx.db.site.findUnique({
        where: { id },
        include: {
          user: true,
          members: siteAuthzSelect(ctx.session.user.id).members,
          installationRepository: {
            select: {
              repositoryFullName: true,
              installation: { select: { id: true, installationId: true } },
            },
          },
        },
      });

      // A pull request preview takes its settings from the live site.
      if (
        !site ||
        site.previewPrNumber != null ||
        !canAdminSite(ctx.session.user.id, site)
      ) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (
        SITE_UPDATE_KEY_ROLE[key] === 'owner' &&
        !isSiteOwner(ctx.session.user.id, site)
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the site owner can change this setting',
        });
      }

      const repoFullName =
        site.installationRepository?.repositoryFullName ?? site.ghRepository;

      // Utils
      const parseIfBoolString = (v: string) =>
        v === 'true' ? true : v === 'false' ? false : v;
      const toNullIfEmpty = (v: string) => (v.trim() === '' ? null : v.trim());

      if (key === 'customDomain') {
        const newDomain = toNullIfEmpty(value);
        if (newDomain) {
          // Re-saving resets the redirect too, so an owner can undo a stuck one.
          const result = await setCustomDomain(site, newDomain, {
            db: ctx.db,
            resetLive: true,
          });
          if (!result.ok) {
            throw new TRPCError({
              code: DOMAIN_ERROR_TRPC_CODE[result.code],
              message: result.message,
            });
          }
        } else {
          await removeCustomDomain(site, { db: ctx.db });
        }
      } else if (key === 'rootDir') {
        const refuse = (message: string) =>
          new TRPCError({ code: 'BAD_REQUEST', message });
        const newRoot = normalizeRootDir(value);
        if (newRoot === undefined) {
          throw refuse(
            'Give the folder as a path inside the repository, e.g. docs/site. A folder inside a one-letter folder is not supported yet.',
          );
        }
        const { ghBranch, installationRepository } = site;
        if (!repoFullName || !ghBranch || !installationRepository) {
          throw refuse(
            "This site isn't connected to GitHub right now, so its root directory can't change. Restore the connection first.",
          );
        }
        // A sync removes every page that isn't in the folder, so a mistyped
        // folder would empty the site.
        const { id: installationDbId, installationId } =
          installationRepository.installation;
        const source = await checkRepoSource(
          { fullName: repoFullName, installationDbId },
          ghBranch,
          newRoot,
        );
        if (!source.ok) {
          throw refuse(
            source.code === 'root_dir_not_found' ||
              source.code === 'branch_not_found'
              ? source.message
              : `Couldn't read ${repoFullName} on GitHub, so nothing was changed. Try again in a minute, and check that the Flowershow GitHub App still has access to it.`,
          );
        }
        // Files a running sync has uploaded but not yet listed would stay online.
        if (await isSyncRunning(id)) {
          throw refuse(
            'This site is still syncing. Change the root directory when it has finished.',
          );
        }
        // The sync replaces the old folder's files with the new one's. Save only
        // once it has started: if it can't, nothing changes.
        await triggerGitHubSyncWorkflow({
          siteId: id,
          ghRepository: repoFullName,
          ghBranch: source.branch, // its current name, if it was renamed
          rootDir: newRoot,
          githubInstallationId: installationId.toString(),
        });
        await ctx.db.site.update({
          where: { id },
          data: { rootDir: newRoot, ghBranch: source.branch },
        });
        // Previews show the old folder. They come back at their next push.
        await endPreviews({ previewOfId: id });
      } else {
        const converted = parseIfBoolString(value);
        await ctx.db.site.update({
          where: { id },
          data: { [key]: converted },
        });
      }

      // Analytics (best-effort)
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: ctx.session.user.id,
        event: 'site_settings_changed',
        properties: {
          siteId: site.id,
          setting: key,
          new_value:
            key === 'customDomain' ? (value ? 'set' : 'removed') : value,
        },
      });
      await posthog.shutdown();
      // Return canonical public shape
      const fresh = await ctx.db.site.findUnique({
        where: { id },
        select: fullSiteSelect,
      });
      if (!fresh) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found after update',
        });
      }

      revalidateTag(`${site.id}`);
      return fresh;
    }),
  renameSite: protectedProcedure
    .input(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1).max(SITE_NAME_MAX_LENGTH),
      }),
    )
    .output(fullSiteSchema)
    .mutation(async ({ ctx, input }): Promise<FullSite> => {
      const validation = validateSiteName(input.name);
      if (!validation.ok) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: validation.error });
      }
      const name = validation.name;

      const site = await ctx.db.site.findUnique({
        where: { id: input.id },
        select: { id: true, userId: true },
      });
      if (!site || !isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
      }

      // Exact, case-sensitive per-user uniqueness — the name is the lookup key.
      const clash = await ctx.db.site.findFirst({
        where: {
          userId: site.userId,
          projectName: name,
          id: { not: site.id },
        },
        select: { id: true },
      });
      if (clash) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `You already have a site named "${name}".`,
        });
      }

      await ctx.db.site.update({
        where: { id: site.id },
        data: { projectName: name },
      });

      const fresh = await ctx.db.site.findUnique({
        where: { id: site.id },
        select: fullSiteSelect,
      });
      if (!fresh) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found after rename',
        });
      }

      revalidateTag(`${site.id}`);
      return fresh;
    }),
  setReadAccess: protectedProcedure
    .input(
      z.object({
        id: z.string().min(1),
        mode: z.enum(['PUBLIC', 'PASSWORD', 'MEMBERS']),
        password: z
          .string()
          .refine((s) => asciiPrintableNoEdgeSpaces.test(s), {
            message:
              'Password must be 8–128 printable characters with no leading/trailing spaces.',
          })
          .optional(),
      }),
    )
    .output(fullSiteSchema)
    .mutation(async ({ ctx, input }): Promise<FullSite> => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.id },
        include: { members: siteAuthzSelect(ctx.session.user.id).members },
      });

      // A pull request preview takes its settings from the live site.
      if (
        !site ||
        site.previewPrNumber != null ||
        !canAdminSite(ctx.session.user.id, site)
      ) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      const { mode } = input;
      const closing = isRestricted(mode);
      const wasRestricted = isRestricted(site.privacyMode);

      // An unpaid site may only go public; each restricted mode needs its feature.
      if (closing) {
        const members = isMembersOnly(mode);
        const feature = members
          ? Feature.InvitedReaders
          : Feature.PasswordProtection;
        if (!getEntitlements(site).isPaid || !isFeatureEnabled(feature, site)) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: members
              ? 'Closing your site to everyone else needs a Premium plan'
              : 'Password protection requires a Premium plan',
          });
        }
      }

      const usesPassword = mode === 'PASSWORD';
      if (input.password && !usesPassword) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'A password only applies to Can read with a password',
        });
      }
      // The stored hash is kept only while the site stays on the password;
      // leaving the password clears it, so coming back needs a new one.
      const keptHash =
        site.privacyMode === 'PASSWORD' ? site.accessPasswordHash : null;
      const accessPasswordHash = !usesPassword
        ? null
        : input.password
          ? await bcrypt.hash(input.password, 12)
          : keptHash;
      if (usesPassword && !accessPasswordHash) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'You need to provide a password to set',
        });
      }

      // Old visitor (password) cookies stop working whenever who can read
      // changes, or the password does.
      const bumpTokens = site.privacyMode !== mode || !!input.password;
      const data = {
        privacyMode: mode,
        accessPasswordHash,
        accessPasswordUpdatedAt: new Date(),
        ...(bumpTokens ? { tokenVersion: { increment: 1 } } : {}),
      };
      const friendlyError = () =>
        new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: "Couldn't update file protection. Please try again.",
        });

      if (closing) {
        // Gate first, on every restricted target: the write is idempotent, so
        // a missing marker on an already-restricted site is repaired. If it
        // fails nothing was written; if the DB update then fails the files are
        // just restricted early (fails closed).
        try {
          await setSiteRestricted(input.id, true);
        } catch (e) {
          console.error('Restricted-site marker write failed', e);
          throw friendlyError();
        }
        try {
          await ctx.db.site.update({ where: { id: input.id }, data });
        } catch (err) {
          // No compensating marker delete: that could open the files.
          if (!wasRestricted) {
            console.error(
              `DB/marker drift for site ${input.id}: run scripts/sync-restricted-site-markers.ts`,
              err,
            );
          }
          throw friendlyError();
        }
      } else {
        // Opening: the DB first, then the gate. If opening the gate fails,
        // restore the previous state so the gate and the DB agree.
        try {
          await ctx.db.site.update({ where: { id: input.id }, data });
        } catch (err) {
          console.error('Read access update failed', err);
          throw friendlyError();
        }
        try {
          await setSiteRestricted(input.id, false);
        } catch (e) {
          console.error('Restricted-site marker write failed', e);
          try {
            await ctx.db.site.update({
              where: { id: input.id },
              data: {
                privacyMode: site.privacyMode,
                accessPasswordHash: site.accessPasswordHash,
                accessPasswordUpdatedAt: site.accessPasswordUpdatedAt,
                tokenVersion: site.tokenVersion,
              },
            });
          } catch (err) {
            console.error(
              `DB/marker drift for site ${input.id}: run scripts/sync-restricted-site-markers.ts`,
              err,
            );
          }
          throw friendlyError();
        }
      }

      // Cached public branding must not outlive a change of who can read.
      revalidateTag(input.id);
      revalidateTag(`${input.id}-branding`);

      // Previews are open to anyone with the link, so they go when a site closes.
      if (closing) await endPreviews({ previewOfId: input.id });

      const fresh = await ctx.db.site.findUnique({
        where: { id: input.id },
        select: fullSiteSelect,
      });
      if (!fresh) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found after update',
        });
      }

      return fresh;
    }),

  updateDbConfig: protectedProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        config: z.record(z.string(), z.unknown()),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: {
          id: true,
          configJson: true,
          customDomain: true,
          ...siteAuthzSelect(ctx.session.user.id),
        },
      });

      if (!site || !canAdminSite(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      const patch = input.config as Record<string, unknown>;

      // Custom head is a Premium feature.
      if (
        'head' in patch &&
        typeof patch.head === 'string' &&
        patch.head.trim() !== '' &&
        !isFeatureEnabled(Feature.CustomHead, site)
      ) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Custom head code requires a Premium plan',
        });
      }

      try {
        validateConfigPatch(patch);
      } catch (err) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: err instanceof Error ? err.message : 'Invalid config.',
        });
      }

      const existing = (site.configJson ?? {}) as Record<string, unknown>;
      const merged = deepMerge(existing, patch);

      await ctx.db.site.update({
        where: { id: input.siteId },
        data: { configJson: merged as Prisma.InputJsonValue },
      });

      revalidateTag(input.siteId);
      revalidateTag(`${input.siteId}-config`);
    }),

  getDbConfig: protectedProcedure
    .input(z.object({ siteId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: {
          id: true,
          configJson: true,
          ...siteAuthzSelect(ctx.session.user.id),
        },
      });

      if (!site || !canAdminSite(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      return (site.configJson ?? null) as SiteConfig | null;
    }),

  getAssetUploadUrl: protectedProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        field: z.enum(['favicon', 'image', 'logo']),
        contentType: z.enum([
          'image/webp',
          'image/png',
          'image/jpeg',
          'image/x-icon',
          'image/svg+xml',
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { id: true, ...siteAuthzSelect(ctx.session.user.id) },
      });

      if (!site || !canAdminSite(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      const ext = (input.contentType.split('/')[1] ?? 'webp')
        .replace('x-icon', 'ico')
        .replace('svg+xml', 'svg');
      // A new key per upload: the public URL changes, so the image optimizer
      // and CDN can't keep serving the image this one replaces.
      const key = `${input.siteId}/assets/${input.field}-${randomUUID().slice(0, 8)}.${ext}`;
      const uploadUrl = await generatePresignedUploadUrl(
        key,
        3600,
        input.contentType as ContentType,
      );
      const publicUrl = `https://${env.NEXT_PUBLIC_S3_BUCKET_DOMAIN}/${key}`;

      return { uploadUrl, publicUrl };
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.id },
      });

      if (!site || !isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await deleteSiteContent(site.id);
      await endPreviews({ previewOfId: site.id });
      await deleteRow(() => ctx.db.site.delete({ where: { id: site.id } }));

      const posthog = PostHogClient();
      await finishSiteDeletion(site, posthog);
      posthog.capture({
        distinctId: site.userId,
        event: 'site_deleted',
        properties: { siteId: site.id, client_type: 'web' },
      });
      await posthog.shutdown();

      return { id: site.id };
    }),

  getLatestPublishState: protectedProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(
      async ({
        ctx,
        input,
      }): Promise<{
        isUnpublished: boolean;
        isInProgress: boolean;
        lastPublishedAt: Date | null;
        hasLiveContent: boolean;
        /** Files of the latest publish that failed; their errors are in the publish history. */
        failedFiles: number;
      }> => {
        const site = await ctx.db.site.findUnique({
          where: { id: input.id },
          select: { id: true, ...siteAuthzSelect(ctx.session.user.id) },
        });

        if (!site || !canPublishToSite(ctx.session.user.id, site)) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Site not found',
          });
        }

        const latestPublish = await ctx.db.publish.findFirst({
          where: { siteId: site.id },
          orderBy: { startedAt: 'desc' },
          select: {
            id: true,
            startedAt: true,
            completedAt: true,
            legacy: true,
          },
        });

        if (!latestPublish) {
          // Temporary patch: sites published before Publish record tracking was
          // introduced have no Publish rows. For these sites we infer
          // the last-published time from the most recently updated blob
          const latestBlob = await ctx.db.blob.aggregate({
            where: { siteId: site.id },
            _max: { updatedAt: true },
          });
          if (latestBlob._max.updatedAt) {
            return {
              isUnpublished: false,
              isInProgress: false,
              lastPublishedAt: latestBlob._max.updatedAt,
              hasLiveContent: true,
              failedFiles: 0,
            };
          }
          return {
            isUnpublished: true,
            isInProgress: false,
            lastPublishedAt: null,
            hasLiveContent: false,
            failedFiles: 0,
          };
        }

        // Legacy publishes have no completedAt — treat as complete
        if (!latestPublish.completedAt && !latestPublish.legacy) {
          const hasSomePublishedContent = await ctx.db.blob.findFirst({
            where: {
              siteId: site.id,
              updatedAt: { lt: latestPublish.startedAt },
            },
            select: { id: true },
          });
          return {
            isUnpublished: false,
            isInProgress: true,
            lastPublishedAt: latestPublish.startedAt,
            hasLiveContent: Boolean(hasSomePublishedContent),
            failedFiles: 0,
          };
        }

        const failedFiles = await ctx.db.publishFile.count({
          where: {
            publishId: latestPublish.id,
            status: { in: ['error', 'expired'] },
          },
        });

        return {
          isUnpublished: false,
          isInProgress: false,
          lastPublishedAt: latestPublish.completedAt ?? latestPublish.startedAt,
          hasLiveContent: true,
          failedFiles,
        };
      },
    ),

  getPublishHistory: protectedProcedure
    .input(
      z.object({
        id: z.string().min(1),
        limit: z.number().int().min(1).max(50).default(10),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.id },
        select: { id: true, ...siteAuthzSelect(ctx.session.user.id) },
      });

      if (!site || !canPublishToSite(ctx.session.user.id, site)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
      }

      const publishes = await ctx.db.publish.findMany({
        where: { siteId: site.id },
        orderBy: { startedAt: 'desc' },
        take: input.limit,
        select: {
          id: true,
          startedAt: true,
          completedAt: true,
          source: true,
          gitCommitSha: true,
          gitCommitMessage: true,
          legacy: true,
          user: { select: { username: true } },
          files: {
            select: {
              id: true,
              path: true,
              changeType: true,
              status: true,
              error: true,
            },
          },
        },
      });

      return publishes.map((p) => {
        if (p.legacy) {
          return {
            id: p.id,
            startedAt: p.startedAt,
            source: p.source,
            gitCommitSha: p.gitCommitSha,
            gitCommitMessage: p.gitCommitMessage,
            note: null,
            publishedBy: p.user?.username ?? null,
            isInProgress: false,
            legacy: true,
            counts: {
              added: 0,
              updated: 0,
              deleted: 0,
              errors: 0,
              canceled: 0,
            },
            files: [],
          };
        }

        const files = p.files.filter((f) => f.error !== SKIPPED_BY_DEFAULT);
        // 'expired' files never arrived in storage, so they are failures.
        const failed = (f: (typeof files)[number]) =>
          f.status === 'error' || f.status === 'expired';
        const applied = (f: (typeof files)[number]) =>
          f.status !== 'canceled' && !failed(f);
        return {
          id: p.id,
          startedAt: p.startedAt,
          source: p.source,
          gitCommitSha: p.gitCommitSha,
          gitCommitMessage: p.gitCommitMessage,
          note: skippedNote(p.files),
          publishedBy: p.user?.username ?? null,
          isInProgress: !p.completedAt,
          legacy: false,
          counts: {
            added: files.filter((f) => f.changeType === 'added' && applied(f))
              .length,
            updated: files.filter(
              (f) => f.changeType === 'updated' && applied(f),
            ).length,
            deleted: files.filter(
              (f) => f.changeType === 'deleted' && applied(f),
            ).length,
            errors: files.filter(failed).length,
            canceled: files.filter((f) => f.status === 'canceled').length,
          },
          // Failed files first, so an error isn't lost in a long list.
          files: [...files.filter(failed), ...files.filter((f) => !failed(f))],
        };
      });
    }),

  /**
   * Metadata for linking the site's root `custom.css` as a cached stylesheet
   * (`/custom.css?v=<version>`): a hash of its content and whether it loads
   * Google Fonts. Only this small value is cached, never the CSS itself.
   * `null` when the site has no (or an empty) custom.css. Storage errors throw
   * so they are not cached as "no CSS".
   */
  getCustomStylesheet: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const content = await fetchFile({
            projectId: site.id,
            path: CUSTOM_CSS_PATH,
          });
          if (!content?.trim()) return null;
          return {
            version: customCssVersion(content),
            usesGoogleFonts: usesGoogleFonts(content),
            // Fonts and colours for the site's social cards.
            card: parseCardStyle(content),
          };
        },
        {
          siteId: input.siteId,
          name: 'getCustomStylesheet',
          deps: [input, site],
          tags: [`${input.siteId}-css`],
        },
      );
    }),

  /**
   * Raw HTML of one of the site's reserved site-chrome files (e.g. the custom
   * footer, `_footer.html` at the site root), or null if there is none. Plan
   * gating happens in the layout.
   */
  getSiteChromeFile: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        path: z.enum(SITE_CHROME_FILES),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      try {
        return await siteCache(
          () => fetchFile({ projectId: site.id, path: input.path }),
          {
            siteId: input.siteId,
            name: 'getSiteChromeFile',
            deps: [input, site],
          },
        );
      } catch (error) {
        // Storage is unreachable: the default footer or navbar, for this view.
        console.error('Could not read site file', { ...input, error });
        return null;
      }
    }),

  // Ungated branding subset (title, logo, favicon) for the login page, which
  // renders before auth. Returns only presentation fields, never structure.
  getSiteBranding: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const load = async (useFile: boolean) => {
        const site = await ctx.db.site.findUnique({
          where: { id: input.siteId },
          select: {
            id: true,
            customDomain: true,
            subdomain: true,
            configJson: true,
            privacyMode: true,
          },
        });

        if (!site) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Site not found',
          });
        }

        // Restricted sites: title only, from DB config. No logo or favicon,
        // and no content read from storage.
        if (isRestricted(site.privacyMode)) {
          const dbOnly = resolveSiteConfig(
            (site.configJson ?? null) as SiteConfig | null,
            null,
            { siteId: site.id },
          );
          return { title: dbOnly?.title ?? null, logo: null, favicon: null };
        }

        const siteHostname =
          site.customDomain ??
          `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

        const fileConfig = useFile ? await readConfigFile(site.id) : null;

        const dbConfigJson = (site.configJson ?? null) as SiteConfig | null;
        const resolved = resolveSiteConfig(dbConfigJson, fileConfig, {
          siteId: site.id,
        });
        if (!resolved) return null;

        // TODO: nav.logo is deprecated in favour of root logo
        const rawLogo = resolved.logo ?? resolved.nav?.logo ?? null;
        const rawFavicon = resolved.favicon ?? null;
        const resolveBrand = (value: string) =>
          isEmoji(value)
            ? value
            : resolveContentLink({ target: value, siteHostname });

        return {
          title: resolved.title ?? null,
          logo: rawLogo ? resolveBrand(rawLogo) : null,
          favicon: rawFavicon ? resolveBrand(rawFavicon) : null,
        };
      };
      try {
        return await siteCache(() => load(true), {
          siteId: input.siteId,
          name: 'getSiteBranding',
          deps: [input],
          tags: [`${input.siteId}-branding`],
        });
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        // Storage is unreachable: the dashboard config alone, for this view.
        console.error('Could not read config.json', { ...input, error });
        return await load(false);
      }
    }),

  getConfig: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: {
          id: true,
          customDomain: true,
          subdomain: true,
          configJson: true,
          privacyMode: true,
          tokenVersion: true,
          userId: true,
          user: { select: { username: true } },
        },
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      const load = async (useFile: boolean) => {
        const siteHostname =
          site.customDomain ??
          `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

        const fileConfig = useFile ? await readConfigFile(site.id) : null;

        const dbConfigJson = (site.configJson ?? null) as SiteConfig | null;
        if (!fileConfig && !dbConfigJson) return null;

        return resolveSiteConfig(dbConfigJson, fileConfig, {
          siteHostname,
          siteId: site.id,
        });
      };
      try {
        return await siteCache(() => load(true), {
          siteId: input.siteId,
          name: 'getConfig',
          deps: [input, site],
          tags: [`${input.siteId}-config`],
        });
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        // Storage is unreachable: the dashboard config alone, for this view.
        console.error('Could not read config.json', { ...input, error });
        return await load(false);
      }
    }),

  getSiteTree: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        orderBy: z.enum(['path', 'title']).default('title'),
        // Cleared config array fields are persisted as `null` in configJson
        // (deepMerge keeps null), so accept null as well as undefined here.
        paths: z.array(z.string()).nullish(),
        contentHide: z.array(z.string()).nullish(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const siteHostname =
            site.customDomain ??
            `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

          // Get all blobs for the site
          const allBlobs = (await ctx.db.blob.findMany({
            where: {
              siteId: site.id,
              OR: [
                // Markdown pages (and converted Word documents): must be
                // processed (metadata present) and not explicitly unpublished.
                {
                  extension: { in: [...MARKDOWN_LIKE_EXTENSIONS] },
                  metadata: { not: Prisma.AnyNull }, // metadata must exist
                  OR: [
                    { metadata: { path: ['publish'], equals: true } }, // explicitly published
                    { metadata: { path: ['publish'], equals: Prisma.AnyNull } }, // no publish field
                  ],
                },
                { extension: { in: ['canvas', 'html'] } },
                // File pages (PDF): a page once the worker gives it an appPath
                // (a PDF beside a same-named Markdown page has none).
                {
                  extension: { in: [...FILE_PAGE_EXTENSIONS] },
                  appPath: { not: null },
                },
              ],
              // Reserved site-chrome files (`_footer.html`) are not pages.
              path: { notIn: [...SITE_CHROME_FILES, ...NOT_FOUND_PAGE_FILES] },
            },
            select: {
              path: true,
              appPath: true,
              permalink: true,
              metadata: true,
            },
          })) as Blob[];
          // A file page that yields its URL to a folder (`blog.pdf` beside
          // `blog/`), `/tags` or a changelog is not served: leave it out.
          const pagePaths = allBlobs.map((b) => b.path);
          const blobs = allBlobs.filter(
            (b) =>
              !isFilePagePath(b.path) ||
              !filePageYieldsTo(b.appPath!, pagePaths),
          );

          const paths = input.paths ?? [];
          const prefixes = paths.map((p) =>
            p.replace(/^\//, '').replace(/\/$/, ''),
          );
          const hidePrefixes = (input.contentHide ?? []).map((p) =>
            p.replace(/^\//, '').replace(/\/$/, ''),
          );
          const filteredBlobs = blobs.filter((b) => {
            // Include filter: if paths are configured, only include matching blobs
            if (
              prefixes.length > 0 &&
              !prefixes.some((p) => b.path === p || b.path.startsWith(`${p}/`))
            ) {
              return false;
            }
            // Hide filter: remove blobs matching any contentHide prefix
            if (
              hidePrefixes.some(
                (p) => b.path === p || b.path.startsWith(`${p}/`),
              )
            ) {
              return false;
            }
            return true;
          });

          const tree = buildSiteTree(filteredBlobs, {
            orderBy: input.orderBy,
          });

          // When a single sidebar path is configured, flatten the tree
          // so the sidebar and breadcrumbs aren't nested inside that one dir.
          const onlyChild = tree.children[0];
          if (
            prefixes.length === 1 &&
            tree.children.length === 1 &&
            onlyChild?.kind === 'dir'
          ) {
            return onlyChild.children;
          }

          return tree.children;
        },
        {
          siteId: input.siteId,
          name: 'getSiteTree',
          deps: [input, site],
          tags: [`${input.siteId}-sitemap`],
        },
      );
    }),
  getListComponentItems: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        dir: z.string().optional(), // absolute dir
        slots: z.looseObject({ media: z.any().optional() }).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findFirst({
        where: {
          AND: [{ id: input.siteId }],
        },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const _dir = (input.dir ?? '').replace(/^\//, '');
          const dir = _dir && (_dir.endsWith('/') ? _dir : `${_dir}/`);
          const dirReadmePattern = dir + 'README.(mdx?|docx)';
          const dirIndexPattern = dir + 'index.(mdx?|docx)';

          const siteHostname =
            site.customDomain ??
            `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

          const siteFilePaths = (
            await ctx.db.blob.findMany({
              where: {
                siteId: input.siteId,
              },
              select: {
                path: true,
              },
            })
          ).map((b) => b.path);
          const siteFiles = siteFilePaths.map((p) => ({ path: p }));

          const blobs = await ctx.db.$queryRaw<
            {
              path: string;
              app_path: string;
              permalink: string | null;
              metadata: PageMetadata | null;
            }[]
          >`
              SELECT "path", "app_path", "permalink", "metadata"
              FROM "Blob"
              WHERE "site_id" = ${site.id}
                AND "path" LIKE ${dir + '%'}
                AND "path" !~ ${dirReadmePattern}
                AND "path" !~ ${dirIndexPattern}
                AND "extension" IN ('md', 'mdx', 'docx')
                AND "app_path" IS NOT NULL
                AND ("metadata"->>'publish') IS DISTINCT FROM 'false'
                AND ${notDraftSql()}
              ORDER BY
                ("metadata"->>'date')::timestamp DESC NULLS LAST,
                "metadata"->>'title' ASC NULLS LAST
          `;

          const items = blobs.map((blob) => {
            const metadata = blob.metadata as PageMetadata | null;
            const mediaFrontmatterField = input.slots?.media ?? 'image';

            if (metadata?.[mediaFrontmatterField]) {
              let value = metadata[mediaFrontmatterField];
              const wikiTarget = extractWikiLinkTarget(value);
              if (wikiTarget !== null) {
                value =
                  matchLinkTarget(wikiTarget, siteFiles)?.path ?? wikiTarget;
              }
              metadata[mediaFrontmatterField] = resolveContentLink({
                target: value,
                siteHostname,
              });
            }

            // Use permalink if available, otherwise use app_path
            const pathToUse = blob.permalink || blob.app_path;
            return {
              url: pathToUse,
              metadata,
            };
          });

          return {
            items,
          };
        },
        {
          siteId: site.id,
          name: 'getListComponentItems',
          deps: [input, site],
          tags: [`${site.id}-${input.dir}-catalog`],
        },
      );
    }),
  getChangelogEntries: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        dir: z.string(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findFirst({
        where: { id: input.siteId },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const dir = normalizeDir(input.dir);
          const siteHostname =
            site.customDomain ??
            `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

          const siteFiles = (
            await ctx.db.blob.findMany({
              where: { siteId: input.siteId },
              select: { path: true },
            })
          ).map((b) => ({ path: b.path }));

          const rows = await ctx.db.blob.findMany({
            where: {
              siteId: input.siteId,
              path: { startsWith: dir ? `${dir}/` : '' },
              extension: { in: ['md', 'mdx'] },
            },
            select: {
              id: true,
              path: true,
              appPath: true,
              permalink: true,
              metadata: true,
            },
          });

          const entries = toChangelogEntries(
            rows as ChangelogBlobRow[],
            dir,
          ).map((entry) => {
            if (!entry.image) return entry;
            let value = entry.image;
            const wikiTarget = extractWikiLinkTarget(value);
            if (wikiTarget !== null) {
              value =
                matchLinkTarget(wikiTarget, siteFiles)?.path ?? wikiTarget;
            }
            return {
              ...entry,
              image: resolveContentLink({ target: value, siteHostname }),
            };
          });

          return { entries };
        },
        {
          siteId: site.id,
          name: 'getChangelogEntries',
          deps: [input, site],
          tags: [`${site.id}-${input.dir}-changelog`],
        },
      );
    }),
  getBlob: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        slug: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const siteForAccess = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });
      await assertSiteAccess(siteForAccess, input.siteId, ctx);

      return await siteCache(
        async () => {
          // Try to find by permalink first, then fallback to appPath
          let blob = await ctx.db.blob.findFirst({
            where: {
              siteId: input.siteId,
              permalink: input.slug,
            },
            orderBy: { path: 'desc' },
          });

          // If not found by permalink, try appPath.
          // When both index.md and README.md exist in the same directory they
          // share the same appPath.  We prefer index.* over README.* (matching
          // the convention of most static-site generators), so fetch all
          // candidates and pick deterministically.
          if (!blob) {
            const candidates = await ctx.db.blob.findMany({
              where: {
                siteId: input.siteId,
                appPath: input.slug,
              },
            });
            // A folder index also beats a same-named file (changelog/README.md
            // over changelog.md); any md/mdx page beats a Word document.
            blob = pickBlobForSlug(candidates) ?? null;
          }

          // The whole site's paths are read only when a lookup needs them
          // (changelog and file-page URLs, wiki links in frontmatter). Reading
          // them on every miss cost ~1 row per site file per uncached page.
          // This runs inside siteCache, where a nested cached read
          // never reads its cache, so a shared cached list would not help.
          let siteFilePaths: string[] | undefined;
          const getSiteFilePaths = async () =>
            (siteFilePaths ??= (
              await ctx.db.blob.findMany({
                where: { siteId: input.siteId },
                select: { path: true },
              })
            ).map((b) => b.path));

          // Changelog URLs: a `changelog/` folder with entries owns its URL, even
          // without a README (the page route renders its index), and otherwise
          // `/changelog` also serves a CHANGELOG.md (any case) in that directory.
          if (
            isChangelogDirName(input.slug) &&
            blob?.permalink !== input.slug
          ) {
            const folder = normalizeDir(input.slug);
            const paths = await getSiteFilePaths();
            if (hasMarkdownInDir(folder, paths)) {
              if (blob && isChangelogFileName(blob.path)) blob = null;
            } else if (!blob && folder.split('/').pop() === 'changelog') {
              const aliasPath = findChangelogFile(dirOf(folder), paths);
              if (aliasPath) {
                blob = await ctx.db.blob.findFirst({
                  where: { siteId: input.siteId, path: aliasPath },
                });
              }
            }
          }

          // A file page (PDF, CSV…) yields its URL to built-in routes (tags,
          // changelog, folders with pages) so their fallbacks take over.
          if (blob && isFilePagePath(blob.path)) {
            if (filePageYieldsTo(input.slug, await getSiteFilePaths())) {
              blob = null;
            }
          }

          // Home page fallback resolution order (when no appPath="/" blob exists):
          // 2. index.html — strong HTML convention, beats arbitrary md fallback
          if (!blob && input.slug === '/') {
            blob = await ctx.db.blob.findFirst({
              where: { siteId: input.siteId, path: 'index.html' },
            });
          }

          // 3. First md/mdx page, else first converted Word document — sort
          //    by appPath, then path as tiebreaker. Non-page markdown (no
          //    appPath) is skipped.
          for (const extensions of [['md', 'mdx'], ['docx']]) {
            if (blob || input.slug !== '/') break;
            blob = await ctx.db.blob.findFirst({
              where: {
                siteId: input.siteId,
                extension: { in: extensions },
                appPath: { not: null },
                // the 404 page is never the home page
                path: { notIn: [...NOT_FOUND_PAGE_FILES] },
              },
              orderBy: [
                { appPath: { sort: 'asc', nulls: 'last' } },
                { path: 'asc' },
              ],
            });
          }

          // 4. First html file — sort by path. Reserved site-chrome files
          //    (`_footer.html`) are never pages; `_` sorts before lowercase
          //    letters, so without this the footer would win.
          if (!blob && input.slug === '/') {
            blob = await ctx.db.blob.findFirst({
              where: {
                siteId: input.siteId,
                extension: 'html',
                path: { notIn: [...SITE_CHROME_FILES] },
              },
              orderBy: { path: 'asc' },
            });
          }

          const site = await ctx.db.site.findFirst({
            where: {
              id: input.siteId,
            },
            select: siteGateSelect,
          });

          // Reserved site-chrome files (`_footer.html`) are never pages
          // (defence in depth; the lookups above should not return them).
          if (!blob || !site || isSiteChromeFile(blob.path)) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: 'Page not found',
            });
          }

          const siteHostname =
            site.customDomain ??
            `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

          const metadata = blob.metadata as PageMetadata | null;
          const resolveFrontmatterLink = async (target: string) => {
            const wikiTarget = extractWikiLinkTarget(target);
            if (wikiTarget !== null) {
              const siteFiles = (await getSiteFilePaths()).map((p) => ({
                path: p,
              }));
              target =
                matchLinkTarget(wikiTarget, siteFiles)?.path ?? wikiTarget;
            }
            return resolveContentLink({ target, siteHostname });
          };

          for (const key of ['image', 'avatar']) {
            if (metadata?.[key]) {
              metadata[key] = await resolveFrontmatterLink(metadata[key]);
            }
          }

          for (const c of metadata?.cta ?? []) {
            c.href = await resolveFrontmatterLink(c.href);
          }

          if (
            metadata?.hero &&
            typeof metadata.hero === 'object' &&
            !Array.isArray(metadata.hero)
          ) {
            if (typeof metadata.hero.image === 'string') {
              metadata.hero.image = await resolveFrontmatterLink(
                metadata.hero.image,
              );
            }

            if (Array.isArray(metadata.hero.cta)) {
              for (const c of metadata.hero.cta) {
                c.href = await resolveFrontmatterLink(c.href);
              }
            }
          }

          return blob;
        },
        {
          siteId: input.siteId,
          name: 'getBlob',
          deps: [input],
          tags: [`${input.siteId}-${input.slug}`],
        },
      );
    }),
  getBlobByPath: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        path: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const siteForAccess = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });
      await assertSiteAccess(siteForAccess, input.siteId, ctx);

      return await siteCache(
        async () => {
          const blob = await ctx.db.blob.findFirst({
            where: {
              siteId: input.siteId,
              path: input.path,
            },
            orderBy: { path: 'desc' },
          });

          if (!blob) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: 'Blob not found',
            });
          }

          return blob;
        },
        {
          siteId: input.siteId,
          name: 'getBlobByPath',
          deps: [input],
          tags: [`${input.siteId}-${input.path}`],
        },
      );
    }),
  getBlobContent: publicProcedure
    .input(
      z.object({
        id: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      // First fetch the blob to get its siteId for proper cache tagging
      const blobForTags = await ctx.db.blob.findFirst({
        where: { id: input.id },
        select: {
          siteId: true,
          site: {
            select: { privacyMode: true, tokenVersion: true, userId: true },
          },
        },
      });

      if (!blobForTags) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Page not found',
        });
      }

      await assertSiteAccess(blobForTags.site, blobForTags.siteId, ctx);

      return await siteCache(
        async () => {
          const blob = await ctx.db.blob.findFirst({
            where: {
              id: input.id,
            },
            orderBy: { path: 'desc' },
            select: { path: true, sha: true, siteId: true },
          });

          if (!blob) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: 'Page not found',
            });
          }

          // A Word document's page content is the Markdown converted from it.
          if (isConvertiblePath(blob.path)) {
            if (!blob.sha) return null;
            return await fetchDerivedMarkdown({
              projectId: blob.siteId,
              path: blob.path,
              sha: blob.sha,
            });
          }

          const content = await fetchFile({
            projectId: blob.siteId,
            path: blob.path,
          });

          return content;
        },
        {
          siteId: blobForTags.siteId,
          name: 'getBlobContent',
          deps: [input],
          tags: [`${input.id}`],
        },
      );
    }),
  getAuthors: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        authors: z.array(z.string().min(1)),
      }),
    )
    .query(
      async ({
        ctx,
        input,
      }): Promise<
        Array<{
          key: string;
          name: string;
          url: string | null;
          avatar?: string;
        }>
      > => {
        const site = await ctx.db.site.findUnique({
          where: { id: input.siteId },
          select: siteGateSelect,
        });

        if (!site) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Site not found',
          });
        }

        await assertSiteAccess(site, input.siteId, ctx);

        return await siteCache(
          async () => {
            const siteHostname =
              site.customDomain ??
              `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

            const files = (
              await ctx.db.blob.findMany({
                where: { siteId: input.siteId },
                select: { path: true },
              })
            ).map((b) => b.path);
            return resolveAuthors(ctx.db as unknown as ListingDb, {
              siteId: input.siteId,
              handles: input.authors,
              siteHostname,
              files,
            });
          },
          {
            siteId: input.siteId,
            name: 'getAuthors',
            deps: [input, site],
            tags: [`${input.siteId}-authors`],
          },
        );
      },
    ),
  getPermalinksMapping: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .output(z.record(z.string(), z.string()))
    .query(async ({ ctx, input }): Promise<Record<string, string>> => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const siteHostname =
            site.customDomain ??
            `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

          const blobs = await ctx.db.blob.findMany({
            where: {
              siteId: input.siteId,
              permalink: { not: null },
            },
            select: {
              path: true,
              permalink: true,
            },
          });

          // Create a mapping of file paths to permalinks
          const mapping: Record<string, string> = {};
          for (const blob of blobs) {
            if (blob.permalink) {
              // TODO prepend paths
              const path = '/' + blob.path;
              mapping[path] = blob.permalink;
            }
          }

          return mapping;
        },
        {
          siteId: input.siteId,
          name: 'getPermalinksMapping',
          deps: [input, site],
          tags: [`${input.siteId}-permalinks-mapping`],
        },
      );
    }),
  getPermalinks: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .output(z.array(z.string()))
    .query(async ({ ctx, input }): Promise<string[]> => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteGateSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const blobs = await ctx.db.blob.findMany({
            where: {
              siteId: site.id,
            },
            select: {
              path: true,
              appPath: true,
            },
          });

          const permalinks = blobs.map((blob) => {
            let prefix: string;
            if (site.customDomain) {
              prefix = '';
            } else {
              prefix = `/@${site.user?.username}/${site.projectName}`;
            }

            return (
              (blob.appPath
                ? prefix + (blob.appPath === '/' ? '' : blob.appPath)
                : prefix + '/' + blob.path) || '/'
            );
          });

          return permalinks;
        },
        {
          siteId: input.siteId,
          name: 'getPermalinks',
          deps: [input, site],
          tags: [`${input.siteId}-permalinks`],
        },
      );
    }),
  getAllBlobPaths: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .output(z.array(z.string()))
    .query(async ({ ctx, input }): Promise<string[]> => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteAccessSelect,
      });

      if (!site) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const blobs = await ctx.db.blob.findMany({
            where: {
              siteId: input.siteId,
            },
            select: {
              path: true,
            },
            orderBy: {
              path: 'asc',
            },
          });

          return blobs.map((blob) => '/' + blob.path); // TODO prepend paths in the db with leading slash
        },
        {
          siteId: input.siteId,
          name: 'getAllBlobPaths',
          deps: [input],
          tags: [`${input.siteId}-blob-paths`],
        },
      );
    }),
  getImageDimensionsMap: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });

      await assertSiteAccess(site, input.siteId, ctx);

      return await siteCache(
        async () => {
          const blobs = await ctx.db.blob.findMany({
            where: {
              siteId: input.siteId,
              width: { not: null },
              height: { not: null },
            },
            select: {
              path: true,
              width: true,
              height: true,
            },
          });

          const map: Record<string, { width: number; height: number }> = {};
          for (const blob of blobs) {
            if (blob.width != null && blob.height != null) {
              map[`/${blob.path}`] = {
                width: blob.width,
                height: blob.height,
              };
            }
          }
          return map;
        },
        {
          siteId: input.siteId,
          name: 'getImageDimensionsMap',
          deps: [input],
          tags: [`${input.siteId}-image-dimensions`],
        },
      );
    }),
  disconnectGitHub: protectedProcedure
    .input(z.object({ siteId: z.string().min(1) }))
    .output(fullSiteSchema)
    .mutation(async ({ ctx, input }): Promise<FullSite> => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
      });

      if (!site || !isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (!site.ghRepository && !site.installationRepositoryId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Site is not connected to a GitHub repository',
        });
      }

      // Clear all GitHub-related fields and disable features that require a repo
      const existingConfig = (site.configJson ?? {}) as Record<string, unknown>;
      // Giscus falls back to ghRepository when giscus.repo is unset, so pin it
      // or every comment disappears once the site publishes another way (gh-1148)
      const existingGiscus =
        existingConfig.giscus &&
        typeof existingConfig.giscus === 'object' &&
        !Array.isArray(existingConfig.giscus)
          ? (existingConfig.giscus as Record<string, unknown>)
          : {};
      const giscusPatch =
        site.ghRepository && !existingGiscus.repo
          ? { giscus: { ...existingGiscus, repo: site.ghRepository } }
          : {};
      await ctx.db.site.update({
        where: { id: input.siteId },
        data: {
          ghRepository: null,
          ghBranch: null,
          rootDir: null,
          installationRepositoryId: null,
          prPreviews: false,
          tree: Prisma.JsonNull,
          configJson: {
            ...existingConfig,
            ...giscusPatch,
            showEditLink: false,
          } as Prisma.InputJsonValue,
        },
      });

      await endPreviews({ previewOfId: input.siteId });

      // Analytics
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: site.userId,
        event: 'site_github_disconnected',
        properties: { id: site.id },
      });
      await posthog.shutdown();

      const fresh = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: fullSiteSelect,
      });

      if (!fresh) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found after update',
        });
      }

      revalidateTag(`${site.id}`);
      revalidateTag(`${site.id}-config`);
      return fresh;
    }),
  /** The "Preview pull requests" switch. Owner only, like the GitHub connection. */
  getPrPreviews: protectedProcedure
    .input(z.object({ siteId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: prPreviewSettingsSelect,
      });
      if (!site || !isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
      }
      const installationId =
        site.installationRepository?.installation.installationId.toString();
      const access = installationId
        ? await getPreviewAccess(installationId).catch(() => null)
        : null;
      return {
        enabled: site.prPreviews,
        blocked: prPreviewsBlocked(site),
        // Set when the GitHub account still has to approve the permission.
        approveUrl: access && !access.granted ? access.approveUrl : null,
      };
    }),
  setPrPreviews: protectedProcedure
    .input(z.object({ siteId: z.string().min(1), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: prPreviewSettingsSelect,
      });
      if (!site || !isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });
      }
      const blocked = input.enabled ? prPreviewsBlocked(site) : null;
      if (blocked) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: blocked });
      }
      // Previews publish other people's unmerged branches, and connecting a
      // repository only takes read access to it.
      if (input.enabled && site.installationRepository) {
        const { repositoryFullName, installation } =
          site.installationRepository;
        const accounts = await ctx.db.account.findMany({
          where: { userId: ctx.session.user.id, provider: 'github' },
          select: { providerAccountId: true },
        });
        if (accounts.length === 0) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: `To turn this on, sign out and sign back in with GitHub, using an account that can push to ${repositoryFullName} and has the same email address as your Flowershow account`,
          });
        }
        const checks = await Promise.allSettled(
          accounts.map((account) =>
            canPush(
              installation.installationId.toString(),
              repositoryFullName,
              account.providerAccountId,
            ),
          ),
        );
        const allowed = checks.some(
          (check) => check.status === 'fulfilled' && check.value,
        );
        const failed = checks.find((check) => check.status === 'rejected');
        if (!allowed && failed) {
          console.error('Could not check push access', failed.reason);
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message:
              "Couldn't check with GitHub whether you can push to the repository. Please try again.",
          });
        }
        if (!allowed) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: `Only someone who can push to ${repositoryFullName} on GitHub can turn on pull request previews`,
          });
        }
      }
      // Only for the repository just checked: it may have been disconnected or
      // replaced while GitHub was answering.
      const { count } = await ctx.db.site.updateMany({
        where: {
          id: input.siteId,
          ...(input.enabled && {
            installationRepositoryId: site.installationRepositoryId,
          }),
        },
        data: { prPreviews: input.enabled },
      });
      if (count === 0) {
        throw new TRPCError({
          code: 'CONFLICT',
          message:
            "The site's GitHub connection has just changed. Reload the page and try again.",
        });
      }
      if (!input.enabled) await endPreviews({ previewOfId: input.siteId });
      return { enabled: input.enabled };
    }),
  reconnectSiteToGitHubApp: protectedProcedure
    .input(z.object({ siteId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
      });

      if (!site || !isSiteOwner(ctx.session.user.id, site)) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (site.installationRepositoryId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Site already has GitHub App access',
        });
      }

      if (!site.ghRepository) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Site has no known repository to reconnect',
        });
      }

      if (!site.ghBranch) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Site has no known branch to reconnect',
        });
      }

      const repoRecord = await ctx.db.gitHubInstallationRepository.findFirst({
        where: {
          installation: { userId: site.userId },
          repositoryFullName: site.ghRepository,
        },
        select: {
          id: true,
          installation: { select: { installationId: true } },
        },
      });

      if (!repoRecord) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `No GitHub App installation found with access to ${site.ghRepository}. Grant access to this repository and try again.`,
        });
      }

      const fresh = await ctx.db.site.update({
        where: { id: input.siteId },
        data: {
          installationRepositoryId: repoRecord.id,
          // Found by name, so it may be another repository: turning previews on
          // checks push access again.
          prPreviews: false,
        },
        select: fullSiteSelect,
      });
      await endPreviews({ previewOfId: input.siteId });

      await triggerGitHubSyncWorkflow({
        siteId: input.siteId,
        ghRepository: site.ghRepository,
        ghBranch: site.ghBranch,
        rootDir: site.rootDir,
        githubInstallationId: repoRecord.installation.installationId.toString(),
      });

      // Analytics
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: site.userId,
        event: 'site_github_reconnected',
        properties: { id: site.id, ghRepository: site.ghRepository },
      });
      await posthog.shutdown();

      return fresh;
    }),
  connectGitHub: protectedProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        ghRepository: z.string().min(1),
        ghBranch: z.string().min(1),
        rootDir: z.string().optional(),
        installationId: z.string().optional(),
      }),
    )
    .output(fullSiteSchema)
    .mutation(async ({ ctx, input }): Promise<FullSite> => {
      const { siteId, ghRepository, ghBranch, rootDir, installationId } = input;

      const site = await ctx.db.site.findUnique({
        where: { id: siteId },
      });

      // A pull request preview takes its files from the live site's repository.
      if (
        !site ||
        site.previewPrNumber != null ||
        !isSiteOwner(ctx.session.user.id, site)
      ) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found',
        });
      }

      if (site.ghRepository) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Site is already connected to a GitHub repository. Disconnect first before connecting to a new repository.',
        });
      }

      // Look up the GitHubInstallationRepository record for this repo,
      // verifying that the installation belongs to the calling user so that
      // a caller cannot use another user's installation token.
      let installationRepoId: string | null = null;
      let verifiedInstallationId: string | undefined;
      let githubInstallationId: string | undefined;
      if (installationId) {
        const repoRecord = await ctx.db.gitHubInstallationRepository.findFirst({
          where: {
            installationId,
            repositoryFullName: ghRepository,
            installation: { userId: ctx.session.user.id },
          },
          select: {
            id: true,
            installation: { select: { installationId: true } },
          },
        });
        if (repoRecord) {
          installationRepoId = repoRecord.id;
          verifiedInstallationId = installationId;
          githubInstallationId =
            repoRecord.installation.installationId.toString();
        }
      }

      // Validate remote branch exists
      const branchExists = await checkIfBranchExists({
        ghRepository,
        ghBranch,
        accessToken: ctx.session.accessToken,
        installationId: verifiedInstallationId,
      });

      if (!branchExists) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Branch ${ghBranch} does not exist in repository ${ghRepository}`,
        });
      }

      // Update site with GitHub connection
      await ctx.db.site.update({
        where: { id: siteId },
        data: {
          ghRepository,
          ghBranch,
          rootDir: rootDir || null,
          prPreviews: false, // turning them on checks access to this repository
          ...(installationRepoId && {
            installationRepository: { connect: { id: installationRepoId } },
          }),
        },
      });

      // Trigger initial sync
      await triggerGitHubSyncWorkflow({
        siteId,
        ghRepository,
        ghBranch,
        rootDir: rootDir || null,
        githubInstallationId,
      });

      // Analytics
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: site.userId,
        event: 'site_github_connected',
        properties: { id: site.id, ghRepository },
      });
      await posthog.shutdown();

      const fresh = await ctx.db.site.findUnique({
        where: { id: siteId },
        select: fullSiteSelect,
      });

      if (!fresh) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Site not found after update',
        });
      }

      revalidateTag(`${site.id}`);
      return fresh;
    }),
  getBacklinks: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        blobId: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const siteForAccess = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });
      await assertSiteAccess(siteForAccess, input.siteId, ctx);

      return await siteCache(
        async () => {
          const links = await ctx.db.link.findMany({
            where: { siteId: input.siteId, targetBlobId: input.blobId },
            distinct: ['sourceBlobId'],
            select: {
              sourceBlob: {
                select: { path: true, appPath: true, metadata: true },
              },
            },
            orderBy: { sourceBlob: { path: 'asc' } },
          });

          return (
            links
              // A draft is reachable by URL but never advertised: listing it
              // here would show its title on every page it links to
              .filter(
                ({ sourceBlob }) =>
                  !isDraft(sourceBlob.metadata) &&
                  !isNotFoundPageFile(sourceBlob.path),
              )
              .map(({ sourceBlob }) => ({
                appPath: sourceBlob.appPath,
                title: (sourceBlob.metadata as Record<string, unknown> | null)
                  ?.title as string | undefined,
              }))
              .filter((b) => b.appPath !== null)
          );
        },
        {
          siteId: input.siteId,
          name: 'getBacklinks',
          deps: [input],
        },
      );
    }),
  getGraphData: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        blobId: z.string().min(1).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const siteForAccess = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });
      await assertSiteAccess(siteForAccess, input.siteId, ctx);

      return await siteCache(
        async () => {
          if (!input.blobId) {
            const [allBlobs, links] = await Promise.all([
              ctx.db.blob.findMany({
                where: { siteId: input.siteId, appPath: { not: null } },
                select: { id: true, path: true, appPath: true, metadata: true },
              }),
              ctx.db.link.findMany({
                where: { siteId: input.siteId, targetBlobId: { not: null } },
                distinct: ['sourceBlobId', 'targetBlobId'],
                select: { sourceBlobId: true, targetBlobId: true },
              }),
            ]);

            // A draft is never advertised, so it is not a node (nor its links)
            const blobs = allBlobs.filter(
              (b) => !isDraft(b.metadata) && !isNotFoundPageFile(b.path),
            );
            const blobIds = new Set(blobs.map((b) => b.id));

            return {
              nodes: blobs.map((b) => ({
                id: b.id,
                appPath: b.appPath as string,
                title: (b.metadata as Record<string, unknown> | null)?.title as
                  | string
                  | undefined,
              })),
              links: links
                .filter(
                  (l) =>
                    l.targetBlobId !== null &&
                    blobIds.has(l.sourceBlobId) &&
                    blobIds.has(l.targetBlobId),
                )
                .map((l) => ({
                  source: l.sourceBlobId,
                  target: l.targetBlobId as string,
                })),
            };
          }

          const directLinks = await ctx.db.link.findMany({
            where: {
              siteId: input.siteId,
              targetBlobId: { not: null },
              OR: [
                { sourceBlobId: input.blobId },
                { targetBlobId: input.blobId },
              ],
            },
            distinct: ['sourceBlobId', 'targetBlobId'],
            select: { sourceBlobId: true, targetBlobId: true },
          });

          const neighborIds = new Set<string>([input.blobId]);
          for (const l of directLinks) {
            neighborIds.add(l.sourceBlobId);
            if (l.targetBlobId) neighborIds.add(l.targetBlobId);
          }

          const neighborIdList = [...neighborIds];

          const [neighborBlobs, interLinks] = await Promise.all([
            ctx.db.blob.findMany({
              where: {
                siteId: input.siteId,
                id: { in: neighborIdList },
                appPath: { not: null },
              },
              select: { id: true, path: true, appPath: true, metadata: true },
            }),
            ctx.db.link.findMany({
              where: {
                siteId: input.siteId,
                targetBlobId: { not: null },
                sourceBlobId: { in: neighborIdList },
                AND: [{ targetBlobId: { in: neighborIdList } }],
              },
              distinct: ['sourceBlobId', 'targetBlobId'],
              select: { sourceBlobId: true, targetBlobId: true },
            }),
          ]);

          const allLinks = [
            ...directLinks,
            ...interLinks.filter(
              (il) =>
                !directLinks.some(
                  (dl) =>
                    dl.sourceBlobId === il.sourceBlobId &&
                    dl.targetBlobId === il.targetBlobId,
                ),
            ),
          ];

          // Drop draft neighbours (and their links); a draft focal page keeps
          // itself, since its viewer is already on it
          const blobs = neighborBlobs.filter(
            (b) =>
              b.id === input.blobId ||
              (!isDraft(b.metadata) && !isNotFoundPageFile(b.path)),
          );
          const blobIds = new Set(blobs.map((b) => b.id));

          return {
            nodes: blobs.map((b) => ({
              id: b.id,
              appPath: b.appPath as string,
              title: (b.metadata as Record<string, unknown> | null)?.title as
                | string
                | undefined,
            })),
            links: allLinks
              .filter(
                (l) =>
                  l.targetBlobId !== null &&
                  blobIds.has(l.sourceBlobId) &&
                  blobIds.has(l.targetBlobId),
              )
              .map((l) => ({
                source: l.sourceBlobId,
                target: l.targetBlobId as string,
              })),
          };
        },
        {
          siteId: input.siteId,
          name: 'getGraphData',
          deps: [input],
          tags: [
            input.blobId
              ? `${input.siteId}-graph-${input.blobId}`
              : `${input.siteId}-global-graph`,
          ],
        },
      );
    }),
  // Tag index for the `/tags` page: every distinct tag on the site (folded by
  // case-insensitive identity, first-seen display casing) with a page count.
  // Sorted by count descending, then tag ascending.
  getTagIndex: publicProcedure
    .input(z.object({ siteId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const siteForAccess = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });
      await assertSiteAccess(siteForAccess, input.siteId, ctx);

      return await siteCache(
        async () => {
          const [rows, drafts] = await Promise.all([
            ctx.db.tag.findMany({
              where: { siteId: input.siteId },
              select: { tag: true, identity: true, blobId: true },
            }),
            // Drafts' tags do not count (a draft is never listed)
            draftBlobIds(ctx.db, input.siteId),
          ]);
          const notFoundBlobs = await ctx.db.blob.findMany({
            where: {
              siteId: input.siteId,
              path: { in: [...NOT_FOUND_PAGE_FILES] },
            },
            select: { id: true },
          });
          for (const b of notFoundBlobs) drafts.add(b.id);

          // Aggregate by identity so `#Book` and `#book` count as one tag.
          const byId = new Map<string, { tag: string; blobs: Set<string> }>();
          for (const row of rows) {
            const id = row.identity;
            if (!id || drafts.has(row.blobId)) continue;
            const entry = byId.get(id);
            if (entry) {
              entry.blobs.add(row.blobId);
            } else {
              byId.set(id, { tag: row.tag, blobs: new Set([row.blobId]) });
            }
          }

          return [...byId.values()]
            .map((e) => ({ tag: e.tag, count: e.blobs.size }))
            .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
        },
        {
          siteId: input.siteId,
          name: 'getTagIndex',
          deps: [input],
        },
      );
    }),
  // Pages carrying a given tag, for the `/tags/{tag}` page. Descendant-inclusive
  // (a parent tag surfaces its subtree, e.g. `book` includes `book/fiction`) and
  // case-insensitive. Sorted by frontmatter date descending when present,
  // otherwise by title ascending.
  getPagesByTag: publicProcedure
    .input(
      z.object({
        siteId: z.string().min(1),
        tag: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      const siteForAccess = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { privacyMode: true, tokenVersion: true, userId: true },
      });
      await assertSiteAccess(siteForAccess, input.siteId, ctx);

      return await siteCache(
        async () => {
          const q = tagIdentity(input.tag);
          if (!q) return [];

          const rows = await ctx.db.tag.findMany({
            where: {
              siteId: input.siteId,
              // `identity` is pre-folded (lowercased) and indexed, so match by
              // exact equality + descendant prefix — both use the B-tree index,
              // unlike the `mode:'insensitive'` ILIKE this replaced.
              OR: [{ identity: q }, { identity: { startsWith: `${q}/` } }],
            },
            distinct: ['blobId'],
            select: {
              blob: {
                select: {
                  path: true,
                  appPath: true,
                  permalink: true,
                  metadata: true,
                },
              },
            },
          });

          // Frontmatter is user-authored YAML: `title: 1984` parses as a
          // number, `date`/`description` can be non-strings too. The DB column
          // is `Json`, so these arrive untyped — coerce to `string | undefined`
          // at runtime instead of trusting a cast, otherwise a numeric title
          // reaches `.localeCompare` below and throws (500 on the tag page).
          const asStr = (v: unknown): string | undefined =>
            typeof v === 'string' ? v : undefined;
          // Titles are display labels, so preserve numeric/boolean values
          // (e.g. `title: 1984` → "1984") rather than dropping them.
          const asLabel = (v: unknown): string | undefined =>
            typeof v === 'string'
              ? v
              : typeof v === 'number' || typeof v === 'boolean'
                ? String(v)
                : undefined;
          const pages = rows
            // A draft is reachable by URL but never listed
            .filter(
              ({ blob }) =>
                !isDraft(blob.metadata) && !isNotFoundPageFile(blob.path),
            )
            .map(({ blob }) => {
              const metadata = blob.metadata as Record<string, unknown> | null;
              const href = blob.permalink ?? blob.appPath;
              return {
                href,
                title: asLabel(metadata?.title),
                date: asStr(metadata?.date),
                description: asStr(metadata?.description),
              };
            })
            .filter((p): p is typeof p & { href: string } => p.href !== null);

          pages.sort((a, b) => {
            const da = a.date ? Date.parse(a.date) : NaN;
            const db = b.date ? Date.parse(b.date) : NaN;
            const aHas = !Number.isNaN(da);
            const bHas = !Number.isNaN(db);
            if (aHas && bHas && da !== db) return db - da; // date desc
            if (aHas !== bHas) return aHas ? -1 : 1; // dated pages first
            return (a.title ?? a.href).localeCompare(b.title ?? b.href);
          });

          return pages;
        },
        {
          siteId: input.siteId,
          name: 'getPagesByTag',
          deps: [input],
        },
      );
    }),
});

// ---- Util: ensure unique project name per user ----
// Name dedup is per-user and exact, used only by dashboard `create` so it
// never hard-fails on a colliding name. Renaming does NOT auto-dedup — it
// surfaces the clash as a CONFLICT (see `renameSite`). See ADR-0011.
async function ensureUniqueProjectName(
  prisma: PrismaClient,
  userId: string,
  base: string,
) {
  let name = base;
  let n = 2;
  // Small cap to avoid pathological loops; unique constraint is the real backstop.
  while (
    await prisma.site.findFirst({
      where: { projectName: name, userId },
      select: { id: true },
    })
  ) {
    name = `${base}-${n}`;
    n++;
  }
  return name;
}
