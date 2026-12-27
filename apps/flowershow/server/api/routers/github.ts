import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { getInstallationToken } from '@/lib/github';
import { githubAppInstallUrl } from '@/lib/github-install-url';
import {
  listInstallationRepositories,
  syncInstallationRepositories,
} from '@/lib/installation-repositories';
import { createTRPCRouter, protectedProcedure } from '@/server/api/trpc';

/**
 * GitHub App tRPC Router
 * Handles GitHub App installation management and repository queries
 */
export const githubRouter = createTRPCRouter({
  /**
   * List all GitHub App installations for the authenticated user
   */
  listInstallations: protectedProcedure.query(async ({ ctx }) => {
    const installations = await ctx.db.gitHubInstallation.findMany({
      where: {
        userId: ctx.session.user.id,
      },
      include: {
        repositories: {
          orderBy: {
            repositoryName: 'asc',
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return installations.map((installation) => ({
      id: installation.id,
      installationId: installation.installationId.toString(),
      accountType: installation.accountType,
      accountLogin: installation.accountLogin,
      accountId: installation.accountId.toString(),
      suspendedAt: installation.suspendedAt,
      suspendedBy: installation.suspendedBy,
      createdAt: installation.createdAt,
      updatedAt: installation.updatedAt,
      repositories: installation.repositories.map((repo) => ({
        id: repo.id,
        repositoryId: repo.repositoryId.toString(),
        repositoryName: repo.repositoryName,
        repositoryFullName: repo.repositoryFullName,
        isPrivate: repo.isPrivate,
        createdAt: repo.createdAt,
      })),
    }));
  }),

  /**
   * Get a specific installation by ID
   */
  getInstallation: protectedProcedure
    .input(z.object({ installationId: z.string() }))
    .query(async ({ ctx, input }) => {
      const installation = await ctx.db.gitHubInstallation.findFirst({
        where: {
          id: input.installationId,
          userId: ctx.session.user.id,
        },
        include: {
          repositories: {
            orderBy: {
              repositoryName: 'asc',
            },
          },
        },
      });

      if (!installation) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Installation not found',
        });
      }

      return {
        id: installation.id,
        installationId: installation.installationId.toString(),
        accountType: installation.accountType,
        accountLogin: installation.accountLogin,
        accountId: installation.accountId.toString(),
        suspendedAt: installation.suspendedAt,
        suspendedBy: installation.suspendedBy,
        createdAt: installation.createdAt,
        updatedAt: installation.updatedAt,
        repositories: installation.repositories.map((repo) => ({
          id: repo.id,
          repositoryId: repo.repositoryId.toString(),
          repositoryName: repo.repositoryName,
          repositoryFullName: repo.repositoryFullName,
          isPrivate: repo.isPrivate,
          createdAt: repo.createdAt,
        })),
      };
    }),

  /**
   * Get repositories for a specific installation
   */
  getInstallationRepositories: protectedProcedure
    .input(z.object({ installationId: z.string() }))
    .query(async ({ ctx, input }) => {
      // Verify user owns this installation
      const installation = await ctx.db.gitHubInstallation.findFirst({
        where: {
          id: input.installationId,
          userId: ctx.session.user.id,
        },
      });

      if (!installation) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Installation not found',
        });
      }

      const repositories = await ctx.db.gitHubInstallationRepository.findMany({
        where: {
          installationId: input.installationId,
        },
        orderBy: {
          repositoryName: 'asc',
        },
      });

      return repositories.map((repo) => ({
        id: repo.id,
        repositoryId: repo.repositoryId.toString(),
        repositoryName: repo.repositoryName,
        repositoryFullName: repo.repositoryFullName,
        isPrivate: repo.isPrivate,
        createdAt: repo.createdAt,
      }));
    }),

  /**
   * Sync repositories for an installation from GitHub
   */
  syncInstallation: protectedProcedure
    .input(z.object({ installationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Verify user owns this installation
      const installation = await ctx.db.gitHubInstallation.findFirst({
        where: {
          id: input.installationId,
          userId: ctx.session.user.id,
        },
      });

      if (!installation) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Installation not found',
        });
      }

      // Get installation access token
      const installationAccessToken = await getInstallationToken(
        installation.id,
      );

      const list = await listInstallationRepositories(installationAccessToken);
      await syncInstallationRepositories(ctx.db, input.installationId, list);

      // Update installation's updatedAt timestamp
      await ctx.db.gitHubInstallation.update({
        where: { id: input.installationId },
        data: { updatedAt: new Date() },
      });

      return {
        success: true,
        repositoriesCount: list.repositories.length,
      };
    }),

  /**
   * Delete an installation from the database
   * Note: This does not uninstall from GitHub - user must do that on GitHub
   */
  deleteInstallation: protectedProcedure
    .input(z.object({ installationId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Verify user owns this installation
      const installation = await ctx.db.gitHubInstallation.findFirst({
        where: {
          id: input.installationId,
          userId: ctx.session.user.id,
        },
      });

      if (!installation) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Installation not found',
        });
      }

      // Check if any sites are linked to repos in this installation
      const linkedSiteCount = await ctx.db.site.count({
        where: {
          installationRepository: {
            installationId: installation.id,
          },
        },
      });

      if (linkedSiteCount > 0) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Cannot delete installation: ${linkedSiteCount} site(s) are using it`,
        });
      }

      // Delete the installation (cascade will delete repositories)
      await ctx.db.gitHubInstallation.delete({
        where: { id: input.installationId },
      });

      return {
        success: true,
      };
    }),

  /**
   * Generate GitHub App installation URL
   * Migrated from /api/github-app/installation-url
   */
  getInstallationUrl: protectedProcedure
    .input(
      z.object({
        suggestedTargetId: z.string().optional(),
      }),
    )
    .mutation(({ input }) => ({
      // A plain route, because a cookie set from this mutation would be lost:
      // the client uses the streaming batch link.
      url: githubAppInstallUrl(input.suggestedTargetId),
    })),
});
