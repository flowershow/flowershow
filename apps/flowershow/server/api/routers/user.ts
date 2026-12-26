import { z } from 'zod';
import { AccountDeletedEmail } from '@/emails/account-deleted';
import { isLiveSiteStatus } from '@/lib/account-plans';
import { env } from '@/env.mjs';
import { ANONYMOUS_USER_ID } from '@/lib/anonymous-user';
import { deleteProject } from '@/lib/content-store';
import { deleteSiteContent } from '@/lib/delete-site-content';
import { removeDomainAndVariantFromVercelProject } from '@/lib/domains';
import { fetchGitHubScopeRepositories, fetchGitHubScopes } from '@/lib/github';
import PostHogClient from '@/lib/server-posthog';
import { sendTransactionalEmail } from '@/lib/transactional-email';
import {
  createTRPCRouter,
  protectedProcedure,
  publicProcedure,
} from '@/server/api/trpc';
import { generatePatToken, hashToken } from '@/lib/cli-auth';
import { listConnectedApps, revokeUserGrant } from '@/lib/oauth/grants';
import { TRPCError } from '@trpc/server';
import type { Plan, PrivacyMode } from '@prisma/client';
import { getEntitlements } from '@/lib/entitlements';
import {
  isSiteOwner,
  memberAccess,
  type SiteAccess,
  siteAuthzSelect,
} from '@/lib/site-authz';

export type DashboardSite = {
  id: string;
  projectName: string;
  subdomain: string;
  customDomain: string | null;
  /** When the custom domain was first served; until then it is not used for links. */
  customDomainLiveAt: Date | null;
  plan: Plan;
  /** The caller's access: owner, or a member's role as granted on a paid site. */
  role: SiteAccess;
  /** A member of an unpaid site: the row stays, but grants nothing. */
  lapsed: boolean;
  ownerUsername: string;
  privacyMode: PrivacyMode;
};

export const userRouter = createTRPCRouter({
  getStats: publicProcedure.query(async ({ ctx }) => {
    // Get total user count (excluding anonymous user)
    const userCount = await ctx.db.user.count({
      where: {
        id: { not: ANONYMOUS_USER_ID },
      },
    });

    // Get recent users with avatars (for social proof display)
    const recentUsers = await ctx.db.user.findMany({
      where: {
        id: { not: ANONYMOUS_USER_ID },
        image: { not: null },
      },
      select: {
        id: true,
        image: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });

    return {
      userCount,
      recentUsers,
    };
  }),
  getUser: protectedProcedure.query(async ({ ctx }) => {
    return await ctx.db.user.findUnique({
      where: { id: ctx.session.user.id },
      select: {
        username: true,
        sites: true,
      },
    });
  }),
  getSites: protectedProcedure
    .input(z.object({ limit: z.number().min(1).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const callerId = ctx.session.user.id;
      const rows = await ctx.db.site.findMany({
        where: {
          OR: [
            { userId: callerId },
            // Every membership, readers included: the dashboard shows them a
            // card that opens the site. REST and MCP keep the publish filter.
            { members: { some: { userId: callerId } } },
          ],
        },
        select: {
          id: true,
          projectName: true,
          subdomain: true,
          customDomain: true,
          customDomainLiveAt: true,
          privacyMode: true,
          user: { select: { username: true } },
          ...siteAuthzSelect(callerId),
        },
      });
      const sites: DashboardSite[] = rows.flatMap((row) => {
        // List presentation only; not an authorization decision. A member's
        // role comes from the row itself, not `siteRole` (which collapses an
        // unpaid site to `lapsed`), so a lapsed card keeps its badge.
        const owned = isSiteOwner(callerId, row);
        const member = row.members[0];
        const role: SiteAccess | null = owned
          ? 'owner'
          : member
            ? memberAccess(member.role)
            : null;
        if (!role) return [];
        return [
          {
            id: row.id,
            projectName: row.projectName,
            subdomain: row.subdomain,
            customDomain: row.customDomain,
            customDomainLiveAt: row.customDomainLiveAt,
            plan: row.plan,
            role,
            lapsed: !owned && !getEntitlements(row).isPaid,
            ownerUsername: row.user.username,
            privacyMode: row.privacyMode,
          },
        ];
      });
      // Owned first, then shared; each group by name.
      sites.sort(
        (a, b) =>
          Number(a.role !== 'owner') - Number(b.role !== 'owner') ||
          a.projectName.localeCompare(b.projectName),
      );
      return input?.limit ? sites.slice(0, input.limit) : sites;
    }),
  getGitHubScopes: protectedProcedure.query(async ({ ctx }) => {
    const accessToken = ctx.session.accessToken;
    return await fetchGitHubScopes(accessToken);
  }),
  getGitHubScopeRepos: protectedProcedure
    .input(z.string())
    .query(async ({ ctx, input: scope }) => {
      const {
        accessToken,
        user: { username },
      } = ctx.session;
      return await fetchGitHubScopeRepositories({
        scope: username === scope ? 'self' : scope,
        accessToken,
      });
    }),
  getAccessTokens: protectedProcedure.query(async ({ ctx }) => {
    return await ctx.db.accessToken.findMany({
      where: {
        userId: ctx.session.user.id,
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: {
        id: true,
        name: true,
        type: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
      },
    });
  }),
  // MCP OAuth "Connected apps" (flowershow-3fr.4).
  getConnectedApps: protectedProcedure.query(async ({ ctx }) => {
    return await listConnectedApps(ctx.session.user.id);
  }),
  revokeConnectedApp: protectedProcedure
    .input(z.object({ grantId: z.string().min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const revoked = await revokeUserGrant(ctx.session.user.id, input.grantId);
      if (!revoked) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'App not found or already disconnected',
        });
      }
      const posthog = PostHogClient();
      posthog.capture({
        distinctId: ctx.session.user.id,
        event: 'mcp_oauth_grant_revoked',
        properties: { grant_id: input.grantId, source: 'dashboard' },
      });
      await posthog.shutdown();
      return { ok: true };
    }),
  createAccessToken: protectedProcedure
    .input(
      z.object({
        name: z
          .string()
          .min(1, 'Name is required')
          .max(100, 'Name is too long'),
        expiresAt: z.iso.datetime().optional().nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { name, expiresAt } = input;

      // Generate PAT token
      const patToken = generatePatToken();
      const hashedToken = hashToken(patToken);

      // Store token in database
      await ctx.db.accessToken.create({
        data: {
          token: hashedToken,
          userId: ctx.session.user.id,
          name,
          type: 'PAT',
          expiresAt: expiresAt ? new Date(expiresAt) : null,
        },
      });

      const posthog = PostHogClient();
      posthog.capture({
        distinctId: ctx.session.user.id,
        event: 'token_created',
        properties: { token_type: 'PAT' },
      });
      await posthog.shutdown();

      // Return the plaintext token ONCE
      return {
        token: patToken,
        message:
          'Token created successfully. Copy this token now - it will not be shown again.',
      };
    }),
  changeUsername: protectedProcedure
    .input(
      z.object({
        newUsername: z
          .string()
          .min(3, 'Username must be at least 3 characters')
          .max(39, 'Username must be at most 39 characters')
          .regex(
            /^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/,
            'Username may only contain alphanumeric characters or single hyphens, and cannot begin or end with a hyphen',
          ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Check if username is already taken
      const existingUser = await ctx.db.user.findUnique({
        where: { username: input.newUsername },
      });

      if (existingUser && existingUser.id !== userId) {
        throw new Error('Username is already taken');
      }

      // Update username
      await ctx.db.user.update({
        where: { id: userId },
        data: { username: input.newUsername },
      });

      const posthog = PostHogClient();
      posthog.capture({
        distinctId: userId,
        event: 'username_changed',
      });
      await posthog.shutdown();

      return { success: true };
    }),
  deleteAccount: protectedProcedure
    .input(
      z.object({
        confirm: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;

      // Get user and check for sites with active subscriptions
      const user = await ctx.db.user.findUnique({
        where: { id: userId },
        select: {
          username: true,
          name: true,
          email: true,
          accountSubscription: { select: { status: true } },
          sites: {
            select: {
              id: true,
              projectName: true,
              customDomain: true,
              subscription: {
                select: { status: true },
              },
            },
          },
        },
      });

      if (!user) {
        throw new Error('User not found');
      }

      if (input.confirm !== user.username) {
        throw new Error('Confirmation does not match username');
      }

      // A live account plan keeps billing a deleted user, so cancel it first.
      if (
        user.accountSubscription &&
        isLiveSiteStatus(user.accountSubscription.status)
      ) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message:
            'Please cancel your account plan before deleting your account.',
        });
      }

      // Check for sites with active subscriptions
      const sitesWithActiveSubscriptions = user.sites.filter(
        (site) => site.subscription?.status === 'active',
      );

      if (sitesWithActiveSubscriptions.length > 0) {
        const siteNames = sitesWithActiveSubscriptions
          .map((s) => s.projectName)
          .join(', ');
        throw new Error(
          `Please delete these sites with active subscriptions first: ${siteNames}`,
        );
      }

      // Capture the address before the row is gone — the confirmation is sent
      // after the delete transaction commits.
      const deletedUserEmail = user.email;
      const deletedUserName = user.name?.split(' ')[0] || user.username;

      const posthog = PostHogClient();

      // Before the user row: if this fails the account and its sites are still
      // there, so the user can try again.
      for (const { id: siteId } of user.sites) {
        try {
          await deleteSiteContent(siteId);
        } catch (err) {
          console.error(`Deleting content of site ${siteId} failed`, err);
          posthog.captureException(err, 'system', {
            operation: 'delete_account_site_content',
            siteId,
          });
          await posthog.shutdown();
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message:
              "Couldn't delete all your site files, so your account is still here. Please try again.",
          });
        }
      }

      // Delete user (cascades to all relations per schema)
      await ctx.db.user.delete({
        where: { id: userId },
      });

      // The account is gone, so from here on failures are reported, not thrown.
      for (const { id: siteId, customDomain } of user.sites) {
        const results = await Promise.allSettled([
          // Again, for files that a publish still running added meanwhile.
          deleteProject(siteId),
          customDomain && env.NEXT_PUBLIC_VERCEL_ENV === 'production'
            ? removeDomainAndVariantFromVercelProject(customDomain)
            : null,
        ]);
        for (const result of results) {
          if (result.status === 'fulfilled') continue;
          console.error(`Clean-up of site ${siteId} failed`, result.reason);
          posthog.captureException(result.reason, 'system', {
            operation: 'delete_account_cleanup',
            siteId,
            customDomain,
          });
        }
      }

      posthog.capture({
        distinctId: userId,
        event: 'account_deleted',
      });
      await posthog.shutdown();

      if (deletedUserEmail) {
        await sendTransactionalEmail({
          to: deletedUserEmail,
          subject: 'Your Flowershow account has been deleted',
          react: AccountDeletedEmail({ userName: deletedUserName }),
          type: 'account_deleted',
          userId,
          idempotencyKey: `account-deleted:${userId}`,
          distinctId: userId,
        });
      }

      return { success: true };
    }),
});
