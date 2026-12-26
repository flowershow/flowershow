import { Prisma, type PrismaClient, type SiteMemberRole } from '@prisma/client';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { SiteInviteEmail, siteInviteSubject } from '@/emails/site-invite';
import { getEntitlements } from '@/lib/entitlements';
import { getSiteOwnOrigin } from '@/lib/site-host';
import {
  INVITE_TTL_MS,
  MAX_PENDING_INVITES,
  MAX_SITE_MEMBERS,
  deleteExpiredInvites,
  generateInviteToken,
  hashInviteToken,
  inviteUrl,
  normalizeInviteEmail,
} from '@/lib/site-invites';
import {
  INVITABLE_ROLES,
  type SiteAccess,
  type SiteRole,
  canAdminSite,
  canManageMember,
  inviteLanding,
  inviteWithinCeiling,
  isSiteOwner,
  memberAccess,
  siteAuthzSelect,
  siteRole,
} from '@/lib/site-authz';
import PostHogClient from '@/lib/server-posthog';
import { sendTransactionalEmail } from '@/lib/transactional-email';
import { createTRPCRouter, protectedProcedure } from '../trpc';

const emailInput = z.string().trim().toLowerCase().email().max(254);
const idInput = z.string().min(1);
const tokenInput = z.string().min(1).max(200);
const roleInput = z.enum(INVITABLE_ROLES);

const notFound = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Site not found' });

const notAMember = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Not a member of this site' });

const memberChanged = () =>
  new TRPCError({
    code: 'CONFLICT',
    message: "That member's role just changed. Reload and try again.",
  });

const alreadyMember = () =>
  new TRPCError({
    code: 'CONFLICT',
    message: 'That person is already a member. Change their role in the list.',
  });

const pendingInviteConflict = () =>
  new TRPCError({
    code: 'CONFLICT',
    message: 'That address already has a pending invite',
  });

type Ctx = { db: PrismaClient };

const MAX_INVITER_NAME = 80;

/**
 * Load a site for the members surface. Only the owner (on any plan) and a
 * paid site's admins get through; everyone else, including editors and
 * lapsed members, gets NOT_FOUND.
 */
async function loadSiteForMembers(
  db: Prisma.TransactionClient,
  siteId: string,
  userId: string,
) {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: {
      id: true,
      projectName: true,
      user: { select: { name: true, username: true, email: true } },
      ...siteAuthzSelect(userId),
    },
  });
  if (!site || !canAdminSite(userId, site)) throw notFound();
  const role: 'owner' | 'admin' = isSiteOwner(userId, site) ? 'owner' : 'admin';
  return { site, role };
}

/** A member's current row. The owner has none, so targeting the owner is NOT_FOUND. */
async function loadMember(
  db: Prisma.TransactionClient,
  siteId: string,
  userId: string,
) {
  const member = await db.siteMember.findUnique({
    where: { siteId_userId: { siteId, userId } },
    select: { userId: true, role: true },
  });
  if (!member) throw notAMember();
  return member;
}

type SiteForMembers = Awaited<ReturnType<typeof loadSiteForMembers>>;

/**
 * Run a change to another member with the caller's own right re-read inside
 * the same serializable transaction as the write. An admin demoted or
 * removed concurrently, or a target changed concurrently, cannot slip
 * through: Postgres aborts one side (P2034), reported as CONFLICT.
 */
async function withMemberAuthority<T>(
  ctx: Ctx,
  siteId: string,
  callerId: string,
  fn: (tx: Prisma.TransactionClient, loaded: SiteForMembers) => Promise<T>,
): Promise<T> {
  try {
    return await ctx.db.$transaction(
      async (tx) => fn(tx, await loadSiteForMembers(tx, siteId, callerId)),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2034'
    ) {
      throw memberChanged();
    }
    throw err;
  }
}

const inviteSelect = {
  id: true,
  siteId: true,
  email: true,
  role: true,
  expiresAt: true,
  invitedBy: true,
  site: {
    select: {
      id: true,
      userId: true,
      plan: true,
      planSource: true,
      projectName: true,
      subdomain: true,
      customDomain: true,
      customDomainLiveAt: true,
      user: { select: { username: true } },
    },
  },
} as const satisfies Prisma.SiteInviteSelect;
type InviteRow = Prisma.SiteInviteGetPayload<{ select: typeof inviteSelect }>;

const callerSelect = {
  email: true,
  emailVerified: true,
} as const satisfies Prisma.UserSelect;
type Caller = Prisma.UserGetPayload<{ select: typeof callerSelect }>;

type InviteState =
  | 'ok'
  | 'not_found'
  | 'expired'
  | 'lapsed'
  | 'inviter_lost_access'
  | 'owner'
  | 'email_mismatch'
  | 'email_untrusted'
  | 'already_member';

export type InviteView = {
  state: InviteState;
  siteId?: string;
  projectName?: string;
  ownerUsername?: string;
  /** Who sent the invite (owner or admin): their name, else their username. */
  inviterName?: string;
  role?: SiteMemberRole;
  /** Only for `email_mismatch` / `email_untrusted`, so the page can name it. */
  invitedEmail?: string;
  /** Only for `already_member`: where the member's link goes. */
  landing?: string;
};

type InviteCheck = {
  state: Exclude<InviteState, 'not_found'>;
  /** The caller's existing role, for `already_member`. */
  memberRole?: SiteMemberRole;
};

const inviteNotFound = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Invite not found' });

function loadCaller(db: Prisma.TransactionClient, userId: string) {
  return db.user.findUnique({ where: { id: userId }, select: callerSelect });
}

/**
 * How an invite names whoever sent it: name, else username, else `fallback`
 * (the owner's username once the inviter's account is gone).
 */
function inviterDisplayName(
  user: { name: string | null; username: string } | null | undefined,
  fallback = 'Someone',
): string {
  return (user?.name || user?.username || fallback).slice(0, MAX_INVITER_NAME);
}

/**
 * Where a reader lands: the site's own origin (its custom domain only once it
 * is live, else its subdomain), or the dashboard when it has no usable host.
 */
function inviteSiteUrl(site: InviteRow['site']): string {
  return getSiteOwnOrigin(site) ?? '/';
}

/**
 * The role the inviter holds on the invite's site now: owner, or a member's
 * access (lapsed on an unpaid site), or null once they are gone.
 */
function inviterRoleNow(
  site: InviteRow['site'],
  invitedBy: string,
  inviterRow: { userId: string; role: SiteMemberRole } | null | undefined,
): SiteRole | null {
  return siteRole(invitedBy, {
    ...site,
    members: inviterRow ? [inviterRow] : [],
  });
}

/**
 * The accept checks, in order, without writing. The member limit is checked
 * separately by `acceptInviteRow` (getInvite has no state for it).
 */
async function checkInvite(
  db: Prisma.TransactionClient,
  invite: InviteRow,
  userId: string,
  caller: Caller | null,
): Promise<InviteCheck> {
  if (invite.expiresAt.getTime() <= Date.now()) return { state: 'expired' };
  if (isSiteOwner(userId, invite.site)) return { state: 'owner' };
  if (!getEntitlements(invite.site).isPaid) return { state: 'lapsed' };
  if (
    !caller?.email ||
    normalizeInviteEmail(caller.email) !== normalizeInviteEmail(invite.email)
  ) {
    return { state: 'email_mismatch' };
  }
  // Only a verified email counts. A linked Google account is not enough: Google
  // may not have verified the address on it.
  if (!caller.emailVerified) return { state: 'email_untrusted' };

  // The invite's role must be within what its inviter may grant *now*: an
  // admin who was demoted or removed since cannot still hand out access.
  // Checked only after the email matches, because accept deletes the invite
  // on this state and a stray token holder must not be able to do that.
  const inviterRow = await db.siteMember.findUnique({
    where: {
      siteId_userId: { siteId: invite.siteId, userId: invite.invitedBy },
    },
    select: { userId: true, role: true },
  });
  const inviterRole = inviterRoleNow(invite.site, invite.invitedBy, inviterRow);
  if (!inviteWithinCeiling(inviterRole, invite.role)) {
    return { state: 'inviter_lost_access' };
  }

  const member = await db.siteMember.findUnique({
    where: { siteId_userId: { siteId: invite.siteId, userId } },
    select: { role: true },
  });
  if (member) return { state: 'already_member', memberRole: member.role };
  return { state: 'ok' };
}

/**
 * The one transaction every accept path shares (the invite page, the
 * dashboard banner and sign-in's reader auto-accept). Every check is re-run
 * inside it against a fresh read of the invite and the caller: verified
 * email, plan, the inviter's ceiling and the member limit.
 */
export async function acceptInviteRow(
  ctx: Ctx,
  inviteId: string,
  userId: string,
): Promise<{ siteId: string; access: SiteAccess; siteUrl: string }> {
  let outcome;
  try {
    outcome = await ctx.db.$transaction(
      async (tx) => {
        const invite = await tx.siteInvite.findUnique({
          where: { id: inviteId },
          select: inviteSelect,
        });
        if (!invite) throw inviteNotFound();
        const caller = await loadCaller(tx, userId);
        const { state, memberRole } = await checkInvite(
          tx,
          invite,
          userId,
          caller,
        );
        const done = {
          siteId: invite.siteId,
          ownerId: invite.site.userId,
          siteUrl: inviteSiteUrl(invite.site),
        };

        switch (state) {
          case 'expired':
            // Returned, not thrown, so the delete commits.
            await tx.siteInvite.delete({ where: { id: invite.id } });
            return { kind: 'expired' as const };
          case 'inviter_lost_access':
            // Returned, not thrown, so the delete commits.
            await tx.siteInvite.delete({ where: { id: invite.id } });
            return { kind: 'inviter_lost_access' as const };
          case 'owner':
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'You already own this site',
            });
          case 'lapsed':
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'This site is no longer on Premium',
            });
          case 'email_mismatch':
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'This invite was sent to a different email address',
            });
          case 'email_untrusted':
            throw new TRPCError({
              code: 'FORBIDDEN',
              message:
                'Sign in with an email link to confirm your address, then accept the invite',
            });
          case 'already_member':
            await tx.siteInvite.delete({ where: { id: invite.id } });
            return {
              kind: 'already_member' as const,
              ...done,
              // The site is paid here (lapsed was checked above).
              access: memberAccess(memberRole ?? invite.role),
            };
          case 'ok':
            break;
        }

        const memberCount = await tx.siteMember.count({
          where: { siteId: invite.siteId },
        });
        if (memberCount >= MAX_SITE_MEMBERS) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: `This site already has ${MAX_SITE_MEMBERS} members`,
          });
        }
        await tx.siteMember.create({
          data: {
            siteId: invite.siteId,
            userId,
            role: invite.role,
            invitedBy: invite.invitedBy,
          },
        });
        await tx.siteInvite.delete({ where: { id: invite.id } });
        return {
          kind: 'joined' as const,
          ...done,
          access: memberAccess(invite.role),
          memberCount: memberCount + 1,
        };
        // Serializable, so concurrent accepts cannot both pass the member
        // count and overshoot MAX_SITE_MEMBERS: Postgres aborts one (P2034).
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      // A concurrent accept of the same invite deleted it first (P2025), or
      // already created this membership (P2002, @@unique([siteId, userId])),
      // or a concurrent write aborted this one (P2034).
      if (err.code === 'P2034') {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'The site changed while accepting. Please try again.',
        });
      }
      if (err.code === 'P2025') throw inviteNotFound();
      if (err.code === 'P2002') {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'You are already a member of this site',
        });
      }
    }
    throw err;
  }

  if (outcome.kind === 'expired') {
    throw new TRPCError({
      code: 'NOT_FOUND',
      message: 'This invite has expired',
    });
  }
  if (outcome.kind === 'inviter_lost_access') {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'This invite is no longer valid. Ask for a new invite.',
    });
  }
  if (outcome.kind === 'joined') {
    await captureMembersChanged(outcome.ownerId, {
      siteId: outcome.siteId,
      memberCount: outcome.memberCount,
      change: 'joined',
    });
  }
  return {
    siteId: outcome.siteId,
    access: outcome.access,
    siteUrl: outcome.siteUrl,
  };
}

/** Roles that sign-in accepts on a plain Continue: readers only. */
export const AUTO_ACCEPT_ROLES = [
  'VIEWER',
  'COMMENTER',
] as const satisfies readonly SiteMemberRole[];

/**
 * At site sign-in (the confirmed POST of owner/authorize), accept a pending
 * invite to `siteId` addressed to the user's email whose role is in `roles`,
 * so an invitee is let in without first visiting the invite link. Returns
 * true when it joined.
 *
 * `roles` defaults to readers: a plain Continue confirms going to the site,
 * not taking on a role, and making someone an editor or admin would put the
 * site in their `fl list` and MCP `list-sites`. Editor and admin invites are
 * accepted only from the confirm page's **Accept and continue**, which names
 * the role, or from the invite page's Accept.
 *
 * Never throws: any refusal by `acceptInviteRow` (unverified email, lapsed
 * plan, inviter lost access, member limit) just means no auto-accept.
 */
export async function acceptPendingInvite(
  db: PrismaClient,
  userId: string,
  siteId: string,
  roles: readonly SiteMemberRole[] = AUTO_ACCEPT_ROLES,
): Promise<boolean> {
  try {
    const invite = await findPendingInvite(db, userId, siteId, roles);
    if (!invite) return false;
    await acceptInviteRow({ db }, invite.id, userId);
    return true;
  } catch (err) {
    // A refusal (TRPCError, CONFLICT from a concurrent write included) is
    // expected and silent; anything else (the database) is worth a log.
    if (!(err instanceof TRPCError)) {
      console.error('Invite accept at site sign-in failed', err);
    }
    return false;
  }
}

/**
 * The pending invite to `siteId` addressed to the user's email whose role is
 * in `roles` (default: viewer or commenter), if any (read-only). The lookup
 * `acceptPendingInvite` uses, so the confirm page can say what Continue will
 * do.
 */
export async function findPendingInvite(
  db: PrismaClient,
  userId: string,
  siteId: string,
  roles: readonly SiteMemberRole[] = AUTO_ACCEPT_ROLES,
): Promise<{ id: string; role: SiteMemberRole } | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  if (!user?.email) return null;
  return db.siteInvite.findFirst({
    where: {
      siteId,
      email: normalizeInviteEmail(user.email),
      expiresAt: { gt: new Date() },
      role: { in: [...roles] },
    },
    select: { id: true, role: true },
  });
}

async function captureMembersChanged(
  ownerId: string,
  props: Record<string, string | number>,
) {
  const posthog = PostHogClient();
  posthog.capture({
    distinctId: ownerId,
    event: 'site_members_changed',
    properties: props,
  });
  await posthog.shutdown();
}

export const siteMemberRouter = createTRPCRouter({
  // The caller's role on a site, for rendering. `lapsed` included.
  myRole: protectedProcedure
    .input(z.object({ siteId: idInput }))
    .query(async ({ ctx, input }): Promise<{ role: SiteRole }> => {
      const userId = ctx.session.user.id;
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: siteAuthzSelect(userId),
      });
      const role = siteRole(userId, site);
      if (!role) throw notFound();
      return { role };
    }),

  // Read-only: the same checks as accept, mapped to a state for the page.
  getInvite: protectedProcedure
    .input(z.object({ token: tokenInput }))
    .query(async ({ ctx, input }): Promise<InviteView> => {
      const userId = ctx.session.user.id;
      const invite = await ctx.db.siteInvite.findUnique({
        where: { tokenHash: hashInviteToken(input.token) },
        select: inviteSelect,
      });
      if (!invite) return { state: 'not_found' };
      const caller = await loadCaller(ctx.db, userId);
      const { state, memberRole } = await checkInvite(
        ctx.db,
        invite,
        userId,
        caller,
      );
      const inviter = await ctx.db.user.findUnique({
        where: { id: invite.invitedBy },
        select: { name: true, username: true },
      });
      const view = {
        state,
        siteId: invite.siteId,
        projectName: invite.site.projectName,
        ownerUsername: invite.site.user.username,
        inviterName: inviterDisplayName(inviter, invite.site.user.username),
        role: invite.role,
      };
      if (state === 'email_mismatch' || state === 'email_untrusted') {
        return { ...view, invitedEmail: invite.email };
      }
      if (state === 'already_member' && memberRole) {
        // The site is paid here (lapsed is checked first).
        return {
          ...view,
          landing: inviteLanding({
            siteId: invite.siteId,
            access: memberAccess(memberRole),
            siteUrl: inviteSiteUrl(invite.site),
          }),
        };
      }
      return view;
    }),

  accept: protectedProcedure
    .input(z.object({ token: tokenInput }))
    .mutation(async ({ ctx, input }) => {
      const invite = await ctx.db.siteInvite.findUnique({
        where: { tokenHash: hashInviteToken(input.token) },
        select: { id: true },
      });
      if (!invite) throw inviteNotFound();
      return acceptInviteRow(ctx, invite.id, ctx.session.user.id);
    }),

  // Invites addressed to the caller's email, shown only when that email is trusted.
  pendingForMe: protectedProcedure.query(async ({ ctx }) => {
    const caller = await loadCaller(ctx.db, ctx.session.user.id);
    if (!caller?.email || !caller.emailVerified) return [];
    const found = await ctx.db.siteInvite.findMany({
      where: {
        email: normalizeInviteEmail(caller.email),
        expiresAt: { gt: new Date() },
      },
      select: inviteSelect,
      orderBy: { createdAt: 'asc' },
    });
    const paid = found.filter((r) => getEntitlements(r.site).isPaid);
    if (paid.length === 0) return [];

    // Hide invites their inviter can no longer grant (accept would refuse).
    const inviterIds = [...new Set(paid.map((r) => r.invitedBy))];
    const inviterRows = await ctx.db.siteMember.findMany({
      where: {
        userId: { in: inviterIds },
        siteId: { in: [...new Set(paid.map((r) => r.siteId))] },
      },
      select: { siteId: true, userId: true, role: true },
    });
    const rows = paid.filter((r) =>
      inviteWithinCeiling(
        inviterRoleNow(
          r.site,
          r.invitedBy,
          inviterRows.find(
            (m) => m.siteId === r.siteId && m.userId === r.invitedBy,
          ),
        ),
        r.role,
      ),
    );

    const inviters = await ctx.db.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.invitedBy))] } },
      select: { id: true, name: true, username: true },
    });
    return rows.map((r) => ({
      id: r.id,
      siteId: r.siteId,
      projectName: r.site.projectName,
      ownerUsername: r.site.user.username,
      inviterName: inviterDisplayName(
        inviters.find((u) => u.id === r.invitedBy),
        r.site.user.username,
      ),
      role: r.role,
    }));
  }),

  acceptPending: protectedProcedure
    .input(z.object({ inviteId: idInput }))
    .mutation(({ ctx, input }) =>
      acceptInviteRow(ctx, input.inviteId, ctx.session.user.id),
    ),

  // Admins and the owner only; editors manage nothing here.
  list: protectedProcedure
    .input(z.object({ siteId: idInput }))
    .query(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const { site, role } = await loadSiteForMembers(
        ctx.db,
        input.siteId,
        userId,
      );

      await deleteExpiredInvites(ctx.db, input.siteId);

      const rows = await ctx.db.siteMember.findMany({
        where: { siteId: input.siteId },
        select: {
          userId: true,
          role: true,
          createdAt: true,
          user: { select: { username: true, name: true, email: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      const members = rows.map((m) => ({
        userId: m.userId,
        username: m.user.username,
        name: m.user.name ?? null,
        email: m.user.email ?? null,
        role: m.role,
        createdAt: m.createdAt,
      }));

      const invites = await ctx.db.siteInvite.findMany({
        where: { siteId: input.siteId },
        select: {
          id: true,
          email: true,
          role: true,
          invitedBy: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      });

      return {
        role,
        owner: { username: site.user.username },
        members,
        invites,
      };
    }),

  // Runs outside the serializable transaction on purpose: the inviter ceiling is re-checked at accept.
  invite: protectedProcedure
    .input(
      z.object({
        siteId: idInput,
        email: emailInput,
        role: roleInput.default('VIEWER'),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const { site, role: callerRole } = await loadSiteForMembers(
        ctx.db,
        input.siteId,
        userId,
      );

      if (!getEntitlements(site).isPaid) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Inviting members requires a Premium plan',
        });
      }
      if (!inviteWithinCeiling(callerRole, input.role)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: "You can't invite someone with that role",
        });
      }

      const email = normalizeInviteEmail(input.email);
      if (site.user.email && normalizeInviteEmail(site.user.email) === email) {
        // An admin gets the same answer as for any member, so the invite form
        // cannot be used to confirm the owner's address.
        throw callerRole === 'owner'
          ? new TRPCError({
              code: 'BAD_REQUEST',
              message: 'You already own this site',
            })
          : alreadyMember();
      }

      await deleteExpiredInvites(ctx.db, input.siteId);

      const existingMember = await ctx.db.user.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          siteMemberships: { some: { siteId: input.siteId } },
        },
        select: { id: true },
      });
      if (existingMember) throw alreadyMember();
      const existingInvite = await ctx.db.siteInvite.findFirst({
        where: { siteId: input.siteId, email },
        select: { id: true },
      });
      if (existingInvite) {
        throw pendingInviteConflict();
      }

      const memberCount = await ctx.db.siteMember.count({
        where: { siteId: input.siteId },
      });
      if (memberCount >= MAX_SITE_MEMBERS) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: `This site already has ${MAX_SITE_MEMBERS} members`,
        });
      }
      const inviteCount = await ctx.db.siteInvite.count({
        where: { siteId: input.siteId },
      });
      if (inviteCount >= MAX_PENDING_INVITES) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: `This site already has ${MAX_PENDING_INVITES} pending invites`,
        });
      }

      // The email names whoever sent it, owner or admin.
      const inviter = await ctx.db.user.findUnique({
        where: { id: userId },
        select: { name: true, username: true },
      });
      const inviterName = inviterDisplayName(inviter);

      const token = generateInviteToken();
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
      let invite;
      try {
        invite = await ctx.db.siteInvite.create({
          data: {
            siteId: input.siteId,
            email,
            tokenHash: hashInviteToken(token),
            invitedBy: userId,
            role: input.role,
            expiresAt,
          },
          select: { id: true, email: true, role: true, expiresAt: true },
        });
      } catch (err) {
        // A simultaneous invite to the same address hit @@unique([siteId, email]).
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          throw pendingInviteConflict();
        }
        throw err;
      }

      const { sent } = await sendTransactionalEmail({
        to: email,
        subject: siteInviteSubject(inviterName, site.projectName, input.role),
        react: SiteInviteEmail({
          inviterName,
          projectName: site.projectName,
          role: input.role,
          acceptUrl: inviteUrl(token),
        }),
        type: 'site_invite',
        userId,
        idempotencyKey: `site-invite:${invite.id}`,
        distinctId: userId,
        properties: { site_id: input.siteId },
      });
      if (!sent) {
        // The raw token is unrecoverable and there is no resend, so drop the
        // row; otherwise the address would be stuck on "already invited".
        await ctx.db.siteInvite.delete({ where: { id: invite.id } });
        throw new TRPCError({
          code: 'TIMEOUT',
          message: "We couldn't send the invite email. Please try again.",
        });
      }

      return {
        id: invite.id,
        email: invite.email,
        role: invite.role,
        expiresAt: invite.expiresAt,
      };
    }),

  // Owner: anyone, any plan. Admin: anyone below admin, to any role up to admin.
  setRole: protectedProcedure
    .input(z.object({ siteId: idInput, userId: idInput, role: roleInput }))
    .mutation(async ({ ctx, input }) => {
      const callerId = ctx.session.user.id;
      const ownerId = await withMemberAuthority(
        ctx,
        input.siteId,
        callerId,
        async (tx, { site, role: callerRole }) => {
          const target = await loadMember(tx, input.siteId, input.userId);
          if (callerRole !== 'owner' && input.userId === callerId) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: "You can't change your own role",
            });
          }
          if (!canManageMember(callerRole, target.role, input.role)) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: "Only the site owner can change an admin's role",
            });
          }
          // Conditional on the role we checked, so a concurrent change is not overwritten.
          const { count } = await tx.siteMember.updateMany({
            where: {
              siteId: input.siteId,
              userId: input.userId,
              role: target.role,
            },
            data: { role: input.role },
          });
          if (count === 0) throw memberChanged();
          return site.userId;
        },
      );
      await captureMembersChanged(ownerId, {
        siteId: input.siteId,
        change: 'role_changed',
        role: input.role,
      });
      return { ok: true as const };
    }),

  // Owner: any invite, any plan. Admin: only invites below admin.
  revokeInvite: protectedProcedure
    .input(z.object({ siteId: idInput, inviteId: idInput }))
    .mutation(async ({ ctx, input }) => {
      const { role: callerRole } = await loadSiteForMembers(
        ctx.db,
        input.siteId,
        ctx.session.user.id,
      );
      const invite = await ctx.db.siteInvite.findFirst({
        where: { id: input.inviteId, siteId: input.siteId },
        select: { role: true },
      });
      if (!invite) return { ok: true as const };
      if (!canManageMember(callerRole, invite.role)) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the site owner can revoke an admin invite',
        });
      }
      await ctx.db.siteInvite.deleteMany({
        where: { id: input.inviteId, siteId: input.siteId },
      });
      return { ok: true as const };
    }),

  // Owner: any member, any plan. Admin: only members below admin.
  remove: protectedProcedure
    .input(z.object({ siteId: idInput, userId: idInput }))
    .mutation(async ({ ctx, input }) => {
      const { ownerId, memberCount } = await withMemberAuthority(
        ctx,
        input.siteId,
        ctx.session.user.id,
        async (tx, { site, role: callerRole }) => {
          const target = await loadMember(tx, input.siteId, input.userId);
          if (!canManageMember(callerRole, target.role)) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'Only the site owner can remove an admin',
            });
          }
          // Conditional on the role we checked (an editor promoted meanwhile stays).
          const { count } = await tx.siteMember.deleteMany({
            where: {
              siteId: input.siteId,
              userId: input.userId,
              role: target.role,
            },
          });
          if (count === 0) throw memberChanged();
          const remaining = await tx.siteMember.count({
            where: { siteId: input.siteId },
          });
          return { ownerId: site.userId, memberCount: remaining };
        },
      );
      await captureMembersChanged(ownerId, {
        siteId: input.siteId,
        memberCount,
        change: 'removed',
      });
      return { ok: true as const };
    }),

  // Any member may leave, whatever their role and the plan, so no role check here.
  leave: protectedProcedure
    .input(z.object({ siteId: idInput }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const site = await ctx.db.site.findUnique({
        where: { id: input.siteId },
        select: { id: true, ...siteAuthzSelect(userId) },
      });
      // Owners are not members; they cannot "leave" their own site.
      const role = siteRole(userId, site);
      if (!site || role === null || role === 'owner') {
        throw notFound();
      }
      await ctx.db.siteMember.deleteMany({
        where: { siteId: input.siteId, userId },
      });
      const memberCount = await ctx.db.siteMember.count({
        where: { siteId: input.siteId },
      });
      await captureMembersChanged(site.userId, {
        siteId: input.siteId,
        memberCount,
        change: 'left',
      });
      return { ok: true as const };
    }),
});
