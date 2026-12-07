/**
 * Central authorization for working on a site (publishing, settings,
 * members, annotations, ...). Not to be confused with `lib/site-access.ts`,
 * which gates *visitors* behind a site password.
 *
 * One ladder: viewer < commenter < editor < admin < owner.
 *
 * - The owner is `site.userId` (exactly one), never a `SiteMember` row, and
 *   keeps every right on any plan.
 * - Everyone else is a `SiteMember` row whose `role` maps to `admin`,
 *   `editor`, `commenter` or `viewer`. A member has those rights only while
 *   the site is paid (`getEntitlements(site).isPaid`); on a lapsed site every
 *   member is `lapsed`, keeps their row and may do nothing.
 *
 * What each role may do (`roleAllows`):
 * - read: viewer and up. comment: commenter and up.
 * - publish (CLI, MCP, REST, GitHub sync, delete files, history, annotation
 *   moderation): editor and up.
 * - admin (settings, site config, password protection, analytics, members and
 *   invites, roles up to admin): admin and owner.
 *
 * `isSiteOwner` stays owner-only and guards what nobody else gets: custom
 * domain, root directory, rename, GitHub connection, billing, delete,
 * transfer, and demoting or removing an admin (`canManageMember`).
 *
 * All are pure predicates. Callers keep control of the failure response
 * (404 vs 403, message) because it differs per surface.
 *
 * Edge-safe (reached from `middleware.ts`): only `import type` from Prisma
 * here, and `lib/entitlements.ts` has no runtime Prisma import.
 */

import type { Plan, PlanSource, Prisma, SiteMemberRole } from '@prisma/client';
import { getEntitlements } from '@/lib/entitlements';

type SiteOwnerFields = { userId: string };

/** The caller's relationship to a site; `lapsed` is a member of an unpaid site. */
export type SiteRole =
  | 'owner'
  | 'admin'
  | 'editor'
  | 'commenter'
  | 'viewer'
  | 'lapsed';

/** A role that grants something (every `SiteRole` but `lapsed`). */
export type SiteAccess = Exclude<SiteRole, 'lapsed'>;

/** What a caller wants to do on a site. */
export type SiteNeed = 'read' | 'comment' | 'publish' | 'admin';

/**
 * Fields `siteRole` and the predicates need. `members` should be filtered to
 * the caller (see `siteAuthzSelect`); `siteRole` matches on `userId`
 * regardless.
 */
export type SiteAuthzFields = {
  userId: string;
  plan: Plan;
  planSource?: PlanSource | null;
  members: ReadonlyArray<{ userId: string; role: SiteMemberRole }>;
};

/** Prisma `select` that loads exactly what the predicates need, for `userId`. */
export function siteAuthzSelect(userId: string) {
  return {
    userId: true,
    plan: true,
    planSource: true,
    members: { where: { userId }, select: { userId: true, role: true } },
  } as const satisfies Prisma.SiteSelect;
}

/** Stored member roles that may publish; filters "sites shared with you" lists. */
export const PUBLISH_ROLES: readonly SiteMemberRole[] = ['ADMIN', 'EDITOR'];

/** Roles an invite or role change may set, lowest first. */
export const INVITABLE_ROLES = [
  'VIEWER',
  'COMMENTER',
  'EDITOR',
  'ADMIN',
] as const satisfies readonly SiteMemberRole[];

export type InvitableRole = (typeof INVITABLE_ROLES)[number];

export const PREMIUM_REQUIRED = 'premium_required';
export const PREMIUM_REQUIRED_MESSAGE =
  'This site is shared with you, but its Premium plan has lapsed. Ask the site owner to renew it.';

/** Position of each stored member role on the ladder. Private: compare via the helpers below. */
const MEMBER_RANK: Readonly<Record<SiteMemberRole, number>> = {
  VIEWER: 1,
  COMMENTER: 2,
  EDITOR: 3,
  ADMIN: 4,
};

const rank = (role: SiteMemberRole): number => MEMBER_RANK[role];

/** The lowest rank that satisfies each need. */
const NEED_RANK: Readonly<Record<SiteNeed, number>> = {
  read: MEMBER_RANK.VIEWER,
  comment: MEMBER_RANK.COMMENTER,
  publish: MEMBER_RANK.EDITOR,
  admin: MEMBER_RANK.ADMIN,
};

/** Position of each granting role on the ladder (owner above admin). */
const ACCESS_RANK: Readonly<Record<SiteAccess, number>> = {
  viewer: MEMBER_RANK.VIEWER,
  commenter: MEMBER_RANK.COMMENTER,
  editor: MEMBER_RANK.EDITOR,
  admin: MEMBER_RANK.ADMIN,
  owner: MEMBER_RANK.ADMIN + 1,
};

const MEMBER_ACCESS: Readonly<
  Record<SiteMemberRole, Exclude<SiteAccess, 'owner'>>
> = {
  VIEWER: 'viewer',
  COMMENTER: 'commenter',
  EDITOR: 'editor',
  ADMIN: 'admin',
};

/** The access level a stored member role grants on a paid site. */
export function memberAccess(
  role: SiteMemberRole,
): Exclude<SiteAccess, 'owner'> {
  return MEMBER_ACCESS[role];
}

/** True when `userId` is the owner of `site`. A missing user or site is never an owner. */
export function isSiteOwner(
  userId: string | null | undefined,
  site: SiteOwnerFields | null | undefined,
): boolean {
  if (!userId || !site) return false;
  return site.userId === userId;
}

/** The caller's role on `site`, or null when they have none. */
export function siteRole(
  userId: string | null | undefined,
  site: SiteAuthzFields | null | undefined,
): SiteRole | null {
  if (!userId || !site) return null;
  if (isSiteOwner(userId, site)) return 'owner';
  const row = site.members.find((m) => m.userId === userId);
  if (!row) return null;
  if (!getEntitlements(site).isPaid) return 'lapsed';
  return memberAccess(row.role);
}

/** True when `role` may do `need`. `lapsed`, no role and unknown values allow nothing. */
export function roleAllows(
  role: SiteRole | null | undefined,
  need: SiteNeed,
): boolean {
  if (!role || role === 'lapsed') return false;
  const have = ACCESS_RANK[role] as number | undefined;
  const want = NEED_RANK[need] as number | undefined;
  if (have === undefined || want === undefined) return false;
  return have >= want;
}

type UserId = string | null | undefined;
type MaybeSite = SiteAuthzFields | null | undefined;

/** True when `userId` may read the site's content. */
export function canReadSite(userId: UserId, site: MaybeSite): boolean {
  return roleAllows(siteRole(userId, site), 'read');
}

/** True when `userId` may comment on the site. */
export function canCommentOnSite(userId: UserId, site: MaybeSite): boolean {
  return roleAllows(siteRole(userId, site), 'comment');
}

/** True when `userId` may publish, delete files, see history and moderate annotations. */
export function canPublishToSite(userId: UserId, site: MaybeSite): boolean {
  return roleAllows(siteRole(userId, site), 'publish');
}

/** True when `userId` may change settings, see analytics and manage members. */
export function canAdminSite(userId: UserId, site: MaybeSite): boolean {
  return roleAllows(siteRole(userId, site), 'admin');
}

/**
 * The `role` sent to REST and MCP clients. Released `fl` clients know only
 * `owner | editor`, where `editor` means "shared with you"; anything that is
 * not the owner is reported as `editor`.
 */
export function restRole(role: SiteRole): 'owner' | 'editor' {
  return role === 'owner' ? 'owner' : 'editor';
}

/** May `actor` change (next given) or remove (next omitted) a member, or revoke an invite, whose role is `target`? */
export function canManageMember(
  actor: SiteRole | null,
  target: SiteMemberRole,
  next?: SiteMemberRole,
): boolean {
  if (actor === 'owner') return true;
  if (actor !== 'admin') return false;
  return rank(target) < rank('ADMIN') && rank(next ?? target) <= rank('ADMIN');
}

/** Is an invite for `inviteRole` within what `inviter` may grant right now? */
export function inviteWithinCeiling(
  inviter: SiteRole | null,
  inviteRole: SiteMemberRole,
): boolean {
  return roleAllows(inviter, 'admin') && rank(inviteRole) <= rank('ADMIN');
}

/**
 * A role that reaches the site's dashboard pages. Readers (viewer, commenter)
 * have no dashboard page for a site: they are sent to the site itself.
 */
export type PublishAccess = 'owner' | 'admin' | 'editor';

/** Dashboard landing page for a site: settings for admins and owners, history for editors. */
export function dashboardSitePath(
  siteId: string,
  access: PublishAccess,
): string {
  return roleAllows(access, 'admin')
    ? `/site/${siteId}/settings`
    : `/site/${siteId}/history`;
}

/** True when `access` may publish, so it has dashboard pages for the site. */
export function isPublishAccess(access: SiteAccess): access is PublishAccess {
  return roleAllows(access, 'publish');
}

/**
 * Where someone goes after accepting an invite: their dashboard page for the
 * site if they may publish, else (viewer, commenter) the site itself.
 */
export function inviteLanding(accepted: {
  siteId: string;
  access: SiteAccess;
  siteUrl: string;
}): string {
  return isPublishAccess(accepted.access)
    ? dashboardSitePath(accepted.siteId, accepted.access)
    : accepted.siteUrl;
}
