# Private sites PR 1: the admin role — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split today's editor into two roles: **admin** (settings, analytics, members, invites, roles up to admin) and **editor** (publish, history, annotation moderation only), with every authorization check reclassified as "publish" or "admin", released `fl` 2.11 unaffected, and nobody's access changing at any point in the rollout.

**Architecture:** Three deploys. **PR 1a** adds `ADMIN`, `COMMENTER` and `VIEWER` to `SiteMemberRole` and makes new invites and accepts write `ADMIN`; no current code reads the role, so `ADMIN` rows have exactly an editor's rights. The **data migration** then rewrites existing `EDITOR` rows to `ADMIN` as its own deploy, gated on Rufus. **PR 1** lands on migrated data: `lib/site-authz.ts` derives one `SiteRole` (`owner | admin | editor | commenter | viewer | lapsed`) from the caller's member row and `getEntitlements(site).isPaid`; `canManageSite` is deleted and every call site and direct role comparison moves to `canPublishToSite` or `canAdminSite`; REST and MCP keep `role: owner | editor` and add `access`; the members router gains roles on invite, `setRole`, admin-vs-owner rules and an inviter ceiling; the dashboard shows editors only History and Annotations.

**Tech Stack:** Next.js 15 app router, tRPC (superjson), Prisma + Postgres (Neon), Zod, `@flowershow/api-contract` (zod-to-openapi), MCP server (`lib/mcp`), React Email, Vitest, Playwright.

**Spec:** `docs/plans/2026-12-05-private-sites-roles-and-read-access-design.md` (sections "Roles", "Authorization predicates", "Compatibility with released clients", "Invites", "Dashboard", "Premium gating", "Data and migration", "PRs" item 2), review `docs/plans/2026-12-05-private-sites-design-review.md` (B1 to B7, B9), recon `docs/plans/2026-12-05-private-sites-read-paths.md`. Bead `flowershow-dbg.18` (depends on `flowershow-dbg.19`, merged as #1596; blocks `flowershow-dbg.17`).

## Rollout order (deliberate change to an earlier decision)

The spec and Rufus's earlier decision put the editor-to-admin migration **after** PR 1. That leaves a gap in which existing editors, still stored as `EDITOR`, lose settings under PR 1's new meaning. This plan reorders it to remove the gap; the migration still ships as its own deploy and still needs Rufus's go-ahead:

1. **PR 1a** (Task 1): enum values; invite and accept write `ADMIN`. Evidence that this is invisible to current code is in Task 1.
2. **Data migration** (Task 2): `UPDATE ... SET role = 'ADMIN' WHERE role = 'EDITOR'` for members and pending invites. **Needs Rufus's go-ahead before it runs on production.** Under pre-PR-1 code an `ADMIN` row has exactly an editor's rights, so nobody's access changes.
3. **PR 1** (Tasks 3 to 10): lands on migrated data, where every existing member is `ADMIN` and keeps today's rights.

## Rollback

Reverting PR 1 to the code before it is safe only for a short window. That code ignores the stored role, so every member on a paid site (including `EDITOR` rows created after PR 1) briefly gets the old editor rights (settings, password protection, members list, analytics), and the old accept path writes `ADMIN`. Rolling forward again needs no data change.

## Global Constraints

- One ladder: viewer < commenter < editor < admin < owner. The owner is `Site.userId`, never a `SiteMember` row.
- Editor: publish (CLI, MCP, REST, GitHub sync), delete files, see publish history, moderate annotations. Admin: editor plus site settings and site config, password protection, analytics, members and invites, set roles up to admin. Owner only: demote or remove an admin, custom domain, root directory, rename, GitHub connection, billing, delete, transfer.
- Admins may invite, remove and change the role of anyone **below** admin, and may promote someone to admin. Only the owner may demote or remove an admin. An admin cannot change their own role (they can leave). Admins may revoke pending invites whose role is below admin; only the owner revokes an admin invite.
- An invite's role must be within its inviter's **current** ceiling when accepted; otherwise accept fails with "Ask for a new invite" and the invite is deleted.
- `siteRole` returns `lapsed` for any member when `getEntitlements(site).isPaid` is false (never `plan === 'PREMIUM'` in new code). `lapsed` allows nothing. Owner actions on members (remove, set role, revoke) never need Premium; inviting and accepting do.
- REST and MCP `role` stays `owner | editor` (`editor` = "shared with you and you can publish"). New `access` field: `owner | admin | editor | commenter | viewer`. Viewers and commenters never appear in `GET /api/sites`, MCP `list-sites` or `user.getSites`; the three `members: { some: { userId } }` queries filter `role: { in: PUBLISH_ROLES }`.
- The database default for `SiteMember.role` and `SiteInvite.role` stays `EDITOR` in PR 1a and PR 1; the `VIEWER` default moves to PR 2. Every write sets the role explicitly.
- PR 1's role picker and tRPC inputs accept only `EDITOR` and `ADMIN` (`INVITABLE_ROLES`); viewer and commenter become selectable in PR 2.
- PR 1 never writes an `UPDATE ... SET role`; only Task 2 does.
- `lib/site-authz.ts` stays edge-safe (it is reached from `middleware.ts` through `lib/site-owner-session.ts`): type-only Prisma imports, and `lib/entitlements.ts` becomes edge-safe so it can be imported.
- No `'editor'` or `'lapsed_editor'` comparison, no `canManageSite` reference and no `role: 'EDITOR'` literal outside `lib/site-authz.ts` and tests (grep test, Task 7).
- REST changes go contract-first (`packages/api-contract`), then `pnpm turbo build --filter=@flowershow/api-contract`.
- Markdown is never hard-wrapped. Every commit message ends with `Claude-Session: https://claude.ai/code/session_01KA2bCrwGhhUgN1xSWKca5r`.

## Review Focus

1. **An admin calls `siteMember.setRole` or `siteMember.remove` directly (not through the UI) on another admin, on themselves, or on the owner's user id**: FORBIDDEN for the admin cases, NOT_FOUND for the owner (no member row); nothing changes. Pinned by `admin cannot demote, remove or re-role another admin or themselves` (Task 6) and the e2e `admin calls that must be refused` (Task 8).
2. **Released `fl` 2.11 runs `fl list` or `fl ./folder` with no `--name` as an admin of a shared site**: the site comes back as `role: "editor"`, so `IsShared()` stays true and a bare name never resolves to it. Pinned by `lists an admin's shared site with role editor and access admin` (Task 4).
3. **An admin invites someone as admin, is then demoted to editor (or removed) by the owner, and the invitee accepts**: refused with "Ask for a new invite", invite deleted, no member row. Pinned by `refuses an invite whose inviter is no longer an admin` (Task 6).
4. **A site's Premium lapses while it has admins**: admins lose settings and members as well as publishing (REST 403 `premium_required`, dashboard card greyed), while the owner can still remove members, change roles and revoke invites. Pinned by `lapsed admin gets premium_required` (Task 3) and `owner manages members on a lapsed site` (Task 6).
5. **A `VIEWER` or `COMMENTER` row that exists in the database (hand-written, or written by PR 2 code during a rollback)**: it cannot publish, read files over MCP, open the dashboard site, or appear in any site list. Pinned by `viewer and commenter rows publish nothing and list nowhere` (Task 4).

---

## File map

| File | Responsibility |
|---|---|
| `apps/flowershow/prisma/schema.prisma`, `prisma/migrations/20261206120000_site_member_roles/` | PR 1a enum values |
| `apps/flowershow/prisma/migrations/2026120XHHMMSS_existing_editors_become_admins/` | data migration |
| `apps/flowershow/lib/entitlements.ts` | edge-safe (type-only Prisma import) |
| `apps/flowershow/lib/site-authz.ts`, `lib/site-authz.test.ts` | roles, predicates, member-management rules, REST mapping |
| `apps/flowershow/lib/site-role-literals.test.ts` (new) | grep guard |
| `apps/flowershow/lib/site-auth.ts` | `siteAccessDenied(role, need)` |
| `packages/api-contract/src/schemas.ts` | `SiteAccessSchema`, `access` on `SiteSummary` and `SiteLookupResponse` |
| `apps/flowershow/app/api/sites/route.ts`, `app/api/sites/[username]/[projectname]/route.tsx` | `role` + `access`, publish-role filter |
| `apps/flowershow/lib/mcp/deps.ts`, `lib/mcp/server.ts` | `assertCanPublish`, `listSites` with `access` |
| `apps/flowershow/lib/annotations/http.ts`, `lib/site-owner-session.ts`, `app/api/sites/id/[siteId]/annotations/settings/route.ts` | `need` parameter; settings PATCH is admin |
| `apps/flowershow/server/api/types.ts`, `server/api/routers/site.ts`, `routers/stripe.ts`, `routers/annotation.ts`, `app/api/sites/id/[siteId]/owner/{authorize,callback}/route.ts` | publish vs admin reclassification |
| `apps/flowershow/server/api/routers/site-member.ts`, `emails/site-invite.tsx`, `app/(cloud)/dashboard/invite/[token]/{page.tsx,invite-copy.ts}`, `components/dashboard/invite-banner.tsx` | roles on invites, `setRole`, rules, ceiling, `myRole` |
| `apps/flowershow/server/api/routers/user.ts`, `app/(cloud)/dashboard/page.tsx`, `components/dashboard/{site-card,site-tabs,members-panel}.tsx`, `components/dashboard/leave-site-button.tsx` (new), `app/(cloud)/dashboard/site/[id]/{site-tabs-layout.tsx,*/layout.tsx,analytics/page.tsx,history/page.tsx,members/page.tsx,settings/page.tsx}` | dashboard by role |
| `apps/flowershow/e2e/helpers/{seed.ts,auth.ts,trpc.ts}`, `e2e/specs/site-roles.spec.ts`, `playwright.config.ts`, `e2e/README.md` | e2e |
| `content/flowershow-app/docs/reference/collaborators.md`, `content/flowershow-app/docs/agents/mcp.md`, `content/flowershow-app/changelog/2026-12-XX-admins-and-editors.md`, `CONTEXT.md`, `docs/adr/0016-site-membership-and-roles.md` | docs |

---

### Task 1: PR 1a — enum values; new members and invites are written as `ADMIN`

Its own small PR (code change, so a PR, reviewed and merged on green CI).

**Evidence that `ADMIN` rows are invisible to current code** (checked on `origin/main` at `40f8ef3b`; re-run before opening the PR with `git grep -nE "role: ?true|\.role\b|SiteMemberRole|members: ?true|siteMember\.find|siteInvite\.find" origin/main -- apps/flowershow ':!*test*' ':!*e2e*'`):
- No code selects or branches on `SiteMember.role` or `SiteInvite.role`. The only `role: true` selects are `User.role` (`app/api/user/route.ts:45`, `scripts/seed-review-account.ts:259`).
- Every member and invite read uses an explicit `select` without `role`: `siteAuthzSelect` (`lib/site-authz.ts`, `members: { select: { userId: true } }`), `site.ts:574` (`include: { members: siteAuthzSelect(..).members }`), and `site-member.ts:141, 161, 277, 299, 311, 349, 373, 417`.
- Membership checks match on `userId` only (`siteRole`, the `members: { some: { userId } }` queries in `app/api/sites/route.ts:302`, `routers/user.ts:76`, `lib/mcp/deps.ts:321`).
- The only writes: `site-member.ts:216` (`role: 'EDITOR'` at accept) and `site-member.ts:448` (invite create, relies on the default).

**Files:**
- Modify: `apps/flowershow/prisma/schema.prisma:335-337`, `apps/flowershow/server/api/routers/site-member.ts:212-218,448-455`
- Create: `apps/flowershow/prisma/migrations/20261206120000_site_member_roles/migration.sql`
- Test: `apps/flowershow/server/api/routers/__tests__/site-member.test.ts`

**Interfaces:**
- Produces: Prisma `SiteMemberRole = 'VIEWER' | 'COMMENTER' | 'EDITOR' | 'ADMIN'`; defaults unchanged (`EDITOR`).

- [ ] **Step 1: Write the failing tests**

```ts
it('invite writes role ADMIN explicitly', ...)   // siteInvite.create called with data.role === 'ADMIN'
it('accept writes role ADMIN', ...)              // siteMember.create called with data.role === 'ADMIN'
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers/__tests__/site-member.test.ts`
Expected: FAIL (`EDITOR` / no role).

- [ ] **Step 3: Schema, migration, writes.** `enum SiteMemberRole { VIEWER COMMENTER EDITOR ADMIN }`, `@default(EDITOR)` unchanged. Migration:

```sql
ALTER TYPE "SiteMemberRole" ADD VALUE 'VIEWER' BEFORE 'EDITOR';
ALTER TYPE "SiteMemberRole" ADD VALUE 'COMMENTER' BEFORE 'EDITOR';
ALTER TYPE "SiteMemberRole" ADD VALUE 'ADMIN';
```

`site-member.ts`: accept writes `role: 'ADMIN'`; invite create adds `role: 'ADMIN'`, each with a one-line comment: "Today's editor is the new admin; PR 1 lets the inviter choose."

- [ ] **Step 4: Verify**

Run: `cd apps/flowershow && pnpm prisma migrate dev && pnpm prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code && pnpm vitest run --project=unit server/api/routers && pnpm exec tsc --noEmit`
Expected: "Already in sync", diff exit 0, tests PASS.

- [ ] **Step 5: Commit and PR**

```bash
git add apps/flowershow/prisma apps/flowershow/server/api/routers
git commit -m "feat(db): SiteMemberRole gains VIEWER, COMMENTER, ADMIN; new members are written as ADMIN"
```

PR "Member roles: add enum values (private sites PR 1a)", body cites the evidence above. Merge on green CI.

---

### Task 2: Data migration — existing editors become admins (needs Rufus's go-ahead before it runs on production)

> **Gate:** open after PR 1a is live on production; **do not merge until Rufus says go.** Merging deploys it, and the build's `prisma migrate deploy` runs it on production.

**Files:**
- Create: `apps/flowershow/prisma/migrations/2026120XHHMMSS_existing_editors_become_admins/migration.sql`

- [ ] **Step 1: Write the migration.** No cutoff is needed: once PR 1a is live nothing writes `EDITOR`, and rows written as `EDITOR` by old instances during PR 1a's rollout are meant to change too.

```sql
-- Today's editors have what PR 1 calls admin rights. Under pre-PR-1 code an ADMIN row has exactly an editor's rights.
UPDATE "SiteMember" SET "role" = 'ADMIN' WHERE "role" = 'EDITOR';
UPDATE "SiteInvite" SET "role" = 'ADMIN' WHERE "role" = 'EDITOR';
```

- [ ] **Step 2: Rehearse on a Neon branch of production.** Before: `SELECT role, count(*) FROM "SiteMember" GROUP BY role;` and the same for `"SiteInvite"` (expected: tens of `EDITOR` rows). Apply with `prisma migrate deploy` against the branch; re-run: 0 `EDITOR` rows. Paste both outputs into the PR.
- [ ] **Step 3: Open the PR** "Existing editors become admins (private sites, data migration)" with the counts and "Rufus: confirm before merge. Nobody's access changes: current code ignores the role." Do not merge.
- [ ] **Step 4: After Rufus's go and merge:** re-run the counts on production: 0 `EDITOR` rows. PR 1 (Task 10) merges only after this.

---

### Task 3: Roles and predicates in `lib/site-authz.ts`; `canManageSite` deleted

**Files:**
- Modify: `apps/flowershow/lib/site-authz.ts` (rewrite), `apps/flowershow/lib/entitlements.ts:1,70-71`, `apps/flowershow/lib/site-auth.ts:41-58`
- Modify (mechanical, behaviour unchanged; Tasks 5 and 7 reclassify): every `canManageSite` call becomes `canPublishToSite` — `server/api/routers/site.ts` (213, 351, 577, 710, 765, 795, 871, 952), `routers/stripe.ts:610`, `routers/annotation.ts:26,41`, `routers/site-member.ts:58`, `lib/site-owner-session.ts:142`, `app/api/sites/id/[siteId]/owner/authorize/route.ts:82`, `owner/callback/route.ts:76`, `app/(cloud)/dashboard/site/[id]/site-tabs-layout.tsx:34`, `analytics/page.tsx:49`; and the literal comparisons in `app/api/sites/[username]/[projectname]/route.tsx:82-101`, `lib/mcp/deps.ts:106-122`, `routers/site-member.ts:540-546`, `app/api/sites/route.ts:337-340`
- Test: `apps/flowershow/lib/site-authz.test.ts` (rewrite), `apps/flowershow/lib/site-auth.test.ts`

**Interfaces:**
- Produces (all in `lib/site-authz.ts`; `SiteMemberRole`, `Plan`, `PlanSource` are `import type` from `@prisma/client`):

```ts
export type SiteRole = 'owner' | 'admin' | 'editor' | 'commenter' | 'viewer' | 'lapsed';
export type SiteAccess = Exclude<SiteRole, 'lapsed'>;
export type SiteNeed = 'read' | 'comment' | 'publish' | 'admin';
export type SiteAuthzFields = {
  userId: string;
  plan: Plan;
  planSource?: PlanSource | null;
  members: ReadonlyArray<{ userId: string; role: SiteMemberRole }>;
};
export function siteAuthzSelect(userId: string); // { userId, plan, planSource, members: { where: { userId }, select: { userId, role } } }
export const PUBLISH_ROLES: readonly SiteMemberRole[];   // ['ADMIN', 'EDITOR']
export const INVITABLE_ROLES: readonly ['EDITOR', 'ADMIN']; // PR 2 adds VIEWER, COMMENTER
export function siteRole(userId: string | null | undefined, site: SiteAuthzFields | null | undefined): SiteRole | null;
export function roleAllows(role: SiteRole | null | undefined, need: SiteNeed): boolean;
export function canReadSite(userId, site): boolean;      // roleAllows(siteRole(..), 'read')
export function canCommentOnSite(userId, site): boolean;
export function canPublishToSite(userId, site): boolean;
export function canAdminSite(userId, site): boolean;
export function isSiteOwner(userId, site): boolean;      // unchanged
export function memberAccess(role: SiteMemberRole): Exclude<SiteAccess, 'owner'>; // 'ADMIN' -> 'admin' ...
export function restRole(role: SiteRole): 'owner' | 'editor'; // owner -> owner, anything else -> editor
/** May `actor` change (next given) or remove (next omitted) a member, or revoke an invite, whose role is `target`? */
export function canManageMember(actor: SiteRole | null, target: SiteMemberRole, next?: SiteMemberRole): boolean;
/** Is an invite for `inviteRole` within what `inviter` may grant right now? */
export function inviteWithinCeiling(inviter: SiteRole | null, inviteRole: SiteMemberRole): boolean;
/** Dashboard landing page for a site: settings for admins and owners, history for editors. */
export function dashboardSitePath(siteId: string, access: SiteAccess): string;
```

- `lib/site-auth.ts`: `export function siteAccessDenied(role: SiteRole | null, need: 'publish' | 'admin' = 'publish'): NextResponse | null` — null when `roleAllows(role, need)`; `lapsed` -> 403 `premium_required`; a publisher asking for `admin` -> 403 `{ error: 'forbidden', message: 'Only the site owner or an admin can do this' }`; anything else -> today's 403 `forbidden`.

- [ ] **Step 1: Write the failing tests**

```ts
// lib/site-authz.test.ts
const site = (plan: 'FREE' | 'PREMIUM', members: Array<[string, SiteMemberRole]> = []) => ({
  userId: 'owner-1', plan, members: members.map(([userId, role]) => ({ userId, role })),
});
it.each([
  ['owner, FREE', 'owner-1', site('FREE'), 'owner'],
  ['admin, PREMIUM', 'a', site('PREMIUM', [['a', 'ADMIN']]), 'admin'],
  ['editor, PREMIUM', 'e', site('PREMIUM', [['e', 'EDITOR']]), 'editor'],
  ['commenter, PREMIUM', 'c', site('PREMIUM', [['c', 'COMMENTER']]), 'commenter'],
  ['viewer, PREMIUM', 'v', site('PREMIUM', [['v', 'VIEWER']]), 'viewer'],
  ['admin, FREE (lapsed)', 'a', site('FREE', [['a', 'ADMIN']]), 'lapsed'],
  ['viewer, FREE (lapsed)', 'v', site('FREE', [['v', 'VIEWER']]), 'lapsed'],
  ['stranger', 'x', site('PREMIUM', [['a', 'ADMIN']]), null],
])('siteRole: %s', (_l, uid, s, expected) => expect(siteRole(uid, s)).toBe(expected));

// The full table: rows owner..lapsed, null; columns read, comment, publish, admin.
it.each([
  ['owner', true, true, true, true], ['admin', true, true, true, true],
  ['editor', true, true, true, false], ['commenter', true, true, false, false],
  ['viewer', true, false, false, false], ['lapsed', false, false, false, false],
  [null, false, false, false, false],
])('roleAllows(%s)', (role, read, comment, publish, admin) => { /* four expects */ });

it('canManageMember: owner manages anyone; admin only below admin, up to admin', () => {
  expect(canManageMember('owner', 'ADMIN', 'EDITOR')).toBe(true);
  expect(canManageMember('owner', 'ADMIN')).toBe(true);
  expect(canManageMember('admin', 'EDITOR', 'ADMIN')).toBe(true);
  expect(canManageMember('admin', 'EDITOR')).toBe(true);
  expect(canManageMember('admin', 'ADMIN', 'EDITOR')).toBe(false);
  expect(canManageMember('admin', 'ADMIN')).toBe(false);
  expect(canManageMember('editor', 'VIEWER', 'EDITOR')).toBe(false);
  expect(canManageMember('lapsed', 'EDITOR')).toBe(false);
});
it('inviteWithinCeiling', () => {
  expect(inviteWithinCeiling('owner', 'ADMIN')).toBe(true);
  expect(inviteWithinCeiling('admin', 'ADMIN')).toBe(true);
  expect(inviteWithinCeiling('editor', 'EDITOR')).toBe(false);
  expect(inviteWithinCeiling('lapsed', 'EDITOR')).toBe(false);
  expect(inviteWithinCeiling(null, 'EDITOR')).toBe(false);
});
it('restRole keeps released fl clients safe', () => {
  for (const r of ['admin', 'editor', 'commenter', 'viewer'] as const) expect(restRole(r)).toBe('editor');
  expect(restRole('owner')).toBe('owner');
});
it("siteAuthzSelect loads plan, planSource and the caller's role only", () => {
  expect(siteAuthzSelect('u1')).toEqual({ userId: true, plan: true, planSource: true, members: { where: { userId: 'u1' }, select: { userId: true, role: true } } });
});
```

```ts
// lib/site-auth.test.ts
it('lapsed admin gets premium_required', ...)              // siteAccessDenied('lapsed') -> 403, body.error === 'premium_required'
it('editor passes publish, is refused admin', ...)         // null; then 403 'forbidden' with the admin message
it('viewer and commenter are refused publish', ...)        // 403 'forbidden'
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit lib/site-authz.test.ts lib/site-auth.test.ts`
Expected: FAIL (missing exports, old role values).

- [ ] **Step 3: Implement.** `lib/entitlements.ts`: `import type { Plan, PlanSource }`; lines 70-71 become `const plan: Plan = site.plan === 'PREMIUM' ? 'PREMIUM' : 'FREE'; const isPaid = plan === 'PREMIUM';` (no runtime Prisma import). `site-authz.ts`: `siteRole` returns `owner` first, then null without a member row, then `lapsed` when `!getEntitlements(site).isPaid`, else `memberAccess(row.role)`. Rank table `{ VIEWER: 1, COMMENTER: 2, EDITOR: 3, ADMIN: 4 }` private to the file; `canManageMember` = owner, or admin with `rank(target) < rank('ADMIN')` and `rank(next ?? target) <= rank('ADMIN')`; `inviteWithinCeiling` = `roleAllows(inviter, 'admin')` and `rank(inviteRole) <= rank('ADMIN')`. Delete `canManageSite` (no alias) and rewrite the header comment for the new ladder.

Mechanical call-site changes listed under Files, keeping today's behaviour: `canManageSite` -> `canPublishToSite`; lookup route uses `roleAllows(role, 'publish')` and `role === 'lapsed'`, and sends `role: restRole(role)` (Task 4 adds `access`); `mcp/deps.ts` `assertCanManage` becomes `assertCanPublish` (lapsed -> 403 `premium_required`, otherwise `roleAllows(role, 'publish')` or 404); `site-member.ts` `leave` admits any non-null role except `owner`; `api/sites/route.ts` maps with `restRole`.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit`
Expected: PASS; `tsc` proves no `canManageSite` reference remains. Fixtures that build `members: [{ userId }]` gain `role: 'ADMIN'` (the compile errors list them).

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(authz): role ladder, canPublishToSite and canAdminSite replace canManageSite, lapsed via getEntitlements"
```

---

### Task 4: REST, contract and MCP: `access` field, publish-role filter

**Files:**
- Modify: `packages/api-contract/src/schemas.ts:7-17,66-86`, `apps/flowershow/app/api/sites/route.ts:294-342`, `apps/flowershow/app/api/sites/[username]/[projectname]/route.tsx:82-160`, `apps/flowershow/lib/mcp/deps.ts:315-346`, `apps/flowershow/lib/mcp/server.ts:37,305-345`, `apps/flowershow/lib/annotations/http.ts:93-160`, `apps/flowershow/lib/site-owner-session.ts:130-143`, `apps/flowershow/app/api/sites/id/[siteId]/annotations/settings/route.ts:20-37,51`
- Test: `apps/flowershow/app/api/sites/route.test.ts`, `app/api/sites/[username]/[projectname]/route.test.ts`, `lib/mcp/deps.test.ts`, `lib/mcp/server.test.ts`, `app/api/sites/id/[siteId]/annotations/settings/route.test.ts`, `app/api/sites/id/[siteId]/files/route.test.ts`

**Interfaces:**
- Consumes: Task 3 `siteRole`, `roleAllows`, `restRole`, `PUBLISH_ROLES`, `canPublishToSite`, `siteAccessDenied(role, need)`.
- Produces: `export const SiteAccessSchema = z.enum(['owner', 'admin', 'editor', 'commenter', 'viewer']); export type SiteAccess` in the contract; `access: SiteAccessSchema` (required) on `SiteSummarySchema` and on `SiteLookupResponseSchema.site`; MCP `list-sites` items gain `access` with the same enum. `authorizeSiteManager(request, siteId, loadSite, need: 'publish' | 'admin' = 'publish')` and `getSiteManagerFromRequest(request, siteId, loadSite, need = 'publish')`.

- [ ] **Step 1: Write the failing tests**

```ts
// app/api/sites/route.test.ts (includeShared=true)
it("lists an admin's shared site with role editor and access admin", ...)   // ADMIN row on a PREMIUM site -> { role: 'editor', access: 'admin' }
it('lists an EDITOR row as role editor, access editor', ...)
it('filters shared sites by publishing roles', ...)  // findMany where.OR[1].members.some === { userId, role: { in: ['ADMIN', 'EDITOR'] } }
it('leaves out lapsed shared sites', ...)            // FREE site with ADMIN row -> not listed
// files/route.test.ts
it('viewer and commenter rows publish nothing and list nowhere', ...) // POST by a VIEWER or COMMENTER member -> 403 forbidden; GET /api/sites drops such a row the mock returns anyway
// lookup route test
it('admin gets the extended form with role editor and access admin', ...)
it('lapsed admin gets 403 premium_required', ...)
it('viewer gets the public fields only', ...)
// mcp deps
it('listSites returns access and keeps role owner|editor', ...)
it('a VIEWER member cannot listFiles (404 not_found)', ...)
// annotation settings
it('editor may GET settings but PATCH is 403 forbidden, by token and by site cookie', ...)
it('admin may PATCH settings', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit app/api/sites lib/mcp lib/annotations`
Expected: FAIL (no `access`, no role filter).

- [ ] **Step 3: Contract first.** Add `SiteAccessSchema` and the two `access` fields with `.describe('Your full role on this site. role stays owner|editor for older clients.')`; build with `pnpm turbo build --filter=@flowershow/api-contract`.

- [ ] **Step 4: Implement the routes.** `GET /api/sites`: shared branch `members: { some: { userId, role: { in: [...PUBLISH_ROLES] } } }` with no `plan` filter in SQL; after the query keep sites where `canPublishToSite(userId, site)` (drops lapsed and non-publishing rows); map `role: restRole(r)`, `access: r`. Lookup route: add `access`. MCP `listSites`: same `where` and filter (select `siteAuthzSelect(userId)`), add `access`; `server.ts` type and output schema gain `access`, and the text line labels shared sites from `access` (`(admin)`, `(editor)`) instead of the literal comparison. `authorizeSiteManager` passes `need` to `siteAccessDenied` on the bearer path and to `getSiteManagerFromRequest` on the cookie path, which returns the user id only when `roleAllows(siteRole(uid, site), need)`. Annotation settings: `GET` uses `'publish'`, `PATCH` uses `'admin'`. Files, sync, status and `GET /api/sites/id/{id}` keep the default `'publish'`.

- [ ] **Step 5: Run tests, contract build and typecheck**

Run: `pnpm turbo build --filter=@flowershow/api-contract && cd apps/flowershow && pnpm vitest run --project=unit app/api/sites lib/mcp lib/annotations && pnpm exec tsc --noEmit`
Expected: PASS. Swagger at `http://cloud.flowershow.local:3000/api/docs` shows `access` on `SiteSummary` and `SiteLookupResponse`.

- [ ] **Step 6: Commit**

```bash
git commit -am "feat(api): access field with the full role; role stays owner|editor; shared lists need a publishing role"
```

---

### Task 5: tRPC and handshake reclassification (publish vs admin)

**Files:**
- Modify: `apps/flowershow/server/api/types.ts:126-139`, `apps/flowershow/server/api/routers/site.ts` (`update` 325-366, `setPasswordProtection` 556-580, `updateDbConfig` 692-712, `getDbConfig` 753-767, `getAssetUploadUrl` 775-797), `apps/flowershow/server/api/routers/stripe.ts:598-613`
- Test: `apps/flowershow/server/api/routers/__tests__/site.test.ts`, `__tests__/stripe.test.ts`, `__tests__/annotation.test.ts`, `app/api/sites/id/[siteId]/owner/owner-routes.test.ts`

**Interfaces:**
- Consumes: Task 3 `canPublishToSite`, `canAdminSite`, `isSiteOwner`.
- Produces: `SITE_UPDATE_KEY_ROLE: Record<SiteUpdateKey, 'owner' | 'admin'>` (every `'editor'` value becomes `'admin'`).

| Procedure or route | Check after this task |
|---|---|
| `site.getById`, `getLatestPublishState`, `getPublishHistory` | `canPublishToSite` (from Task 3) |
| `site.update` (then owner keys), `setPasswordProtection`, `updateDbConfig`, `getDbConfig`, `getAssetUploadUrl` | `canAdminSite` |
| `stripe.getSiteBillingStatus` | `canAdminSite`, then owner-only null as today |
| `annotation.listForSite`, `setStatus`, `delete`, `deleteAll` | `canPublishToSite` (moderation is editor and above) |
| owner handshake `authorize`, `callback` | `canPublishToSite` (cookie means "can moderate"; PR 2 widens to `canReadSite`) |
| `renameSite`, `delete`, GitHub connect, disconnect, reconnect | `isSiteOwner`, unchanged |

Deliberate: editors still get `sensitiveSiteFields` (`ghRepository`, `ghBranch`, `rootDir`, `plan`, giscus ids, `installationRepository`, temporary-site fields; `server/api/types.ts:27-40`) from `site.getById`. The History page and site header need `ghRepository`, and publishers already see the same metadata from REST `GET /api/sites/id/{id}`; none of it is a secret or a setting they can change.

- [ ] **Step 1: Write the failing tests**

```ts
// __tests__/site.test.ts
it('editor cannot update a setting (NOT_FOUND)', ...)          // EDITOR row, key enableSearch
it('admin can update an admin setting but not customDomain (FORBIDDEN)', ...)
it('editor cannot set password protection, updateDbConfig, getDbConfig or getAssetUploadUrl', ...)
it('editor can read getById (including sensitive fields) and getPublishHistory', ...)
it('SITE_UPDATE_KEY_ROLE classifies every key as owner or admin', () => {
  for (const v of Object.values(SITE_UPDATE_KEY_ROLE)) expect(['owner', 'admin']).toContain(v);
});
// __tests__/stripe.test.ts
it('getSiteBillingStatus is FORBIDDEN for an editor and null for an admin', ...)
// __tests__/annotation.test.ts
it('editor can moderate; viewer cannot (NOT_FOUND)', ...)
// owner-routes.test.ts
it('authorize admits an editor and refuses a commenter', ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers app/api/sites/id`
Expected: FAIL on the editor-refused cases.

- [ ] **Step 3: Implement** per the table. Keep each surface's existing failure code (NOT_FOUND where it returns NOT_FOUND today); the owner-key message in `update` stays.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers app/api/sites/id && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(authz): settings, password, config and billing status need admin; history and moderation need editor"
```

---

### Task 6: Members router: roles on invites, `setRole`, rules, inviter ceiling

**Files:**
- Modify: `apps/flowershow/server/api/routers/site-member.ts` (whole file), `apps/flowershow/emails/site-invite.tsx`, `apps/flowershow/app/(cloud)/dashboard/invite/[token]/page.tsx:22-34`, `app/(cloud)/dashboard/invite/[token]/invite-copy.ts`, `apps/flowershow/components/dashboard/invite-banner.tsx:8-18`
- Test: `apps/flowershow/server/api/routers/__tests__/site-member.test.ts`, the test next to `invite-copy.ts` if present (else create `invite-copy.test.ts`)

**Interfaces:**
- Consumes: Task 3 `siteRole`, `canAdminSite`, `canManageMember`, `inviteWithinCeiling`, `INVITABLE_ROLES`, `memberAccess`, `dashboardSitePath`; `getEntitlements`.
- Produces (tRPC `siteMember.*`):
  - `myRole({ siteId }) -> { role: SiteRole }`; NOT_FOUND when the caller has no role.
  - `list({ siteId })` (admin and owner; others NOT_FOUND) `-> { role: 'owner' | 'admin'; owner: { username }; members: Array<{ userId; username; name: string | null; email: string | null; role: SiteMemberRole; createdAt }>; invites: Array<{ id; email; role: SiteMemberRole; invitedBy: string; expiresAt; createdAt }> }`.
  - `invite({ siteId, email, role: z.enum(INVITABLE_ROLES).default('EDITOR') }) -> { id, email, role, expiresAt }`.
  - `setRole({ siteId, userId, role: z.enum(INVITABLE_ROLES) }) -> { ok: true }`.
  - `remove`, `revokeInvite`, `leave`: same inputs as today.
  - `accept`, `acceptPending -> { siteId: string; access: SiteAccess }`.
  - `InviteView` gains `role?: SiteMemberRole` and state `'inviter_lost_access'`; `pendingForMe` rows gain `role`.
  - `SiteInviteEmail` props gain `role: 'EDITOR' | 'ADMIN'`.

Rules (each one a test below):
- `invite`: caller `canAdminSite`, site `getEntitlements(site).isPaid`, `inviteWithinCeiling(callerRole, role)`. Writes `role` (replacing Task 1's fixed `ADMIN`) and `invitedBy: callerId`. Inviter name is the **caller's** name or username, not the owner's. An existing member: CONFLICT "That person is already a member. Change their role in the list." Limit messages say "members", not "editors".
- `setRole`: caller `canAdminSite`, or the owner on any plan. Target must be a member (else NOT_FOUND "Not a member of this site"); an admin cannot target themselves; `canManageMember(callerRole, target.role, role)` else FORBIDDEN "Only the site owner can change an admin's role". Captures `site_members_changed` with `change: 'role_changed', role`.
- `remove`: owner any member, any plan; admin needs `canManageMember(callerRole, target.role)`; else FORBIDDEN "Only the site owner can remove an admin".
- `revokeInvite`: owner any invite, any plan; admin only invites whose role is below `ADMIN` (`canManageMember(callerRole, invite.role)`); else FORBIDDEN.
- `checkInvite` (inside the accept transaction): lapsed via `getEntitlements(invite.site).isPaid` (select `planSource` too); then the inviter's current role (`siteRole(invite.invitedBy, siteWithInviterMemberRow)`), returning `'inviter_lost_access'` unless `inviteWithinCeiling(inviterRole, invite.role)`. Accept on that state deletes the invite (returned, not thrown, as for `expired`) then throws FORBIDDEN "This invite is no longer valid. Ask for a new invite." The member row copies `invite.role` (replacing Task 1's fixed `ADMIN`).
- `leave`: any member role, including `lapsed`; never the owner.

- [ ] **Step 1: Write the failing tests** (extend `makeDb` so member rows carry `role` and the inviter's member row can be returned)

```ts
it('admin invites an editor and an admin; the email names the role', ...)    // subject 'invited you to edit' / 'invited you to help run'; invitedBy === admin id; inviterName from admin
it('editor cannot invite (NOT_FOUND)', ...)
it('invite refuses an existing member with "Change their role in the list"', ...)
it('owner sets any member to ADMIN or EDITOR', ...)
it('admin promotes an editor to admin', ...)
it('admin cannot demote, remove or re-role another admin or themselves', ...)  // FORBIDDEN, no update/delete called
it('setRole on the owner id is NOT_FOUND', ...)
it('setRole rejects VIEWER and COMMENTER in PR 1 (BAD_REQUEST from zod)', ...)
it('owner manages members on a lapsed site', ...)    // FREE site: setRole, remove, revokeInvite succeed for owner; admin gets NOT_FOUND
it('accept copies the invite role to the member row', ...)
it('refuses an invite whose inviter is no longer an admin', ...)   // inviter row EDITOR or missing -> FORBIDDEN 'Ask for a new invite', invite deleted, no member created
it('accepts a migrated invite sent by the owner (role ADMIN)', ...)
it('accept returns access so the caller lands on history (editor) or settings (admin)', ...)
it('list is admin-only and returns roles and invite roles', ...)
it("admin revokes an editor invite but not an admin invite", ...)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers/__tests__/site-member.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the router per the rules. Replace `loadManagedSite` and `loadOwnedSite` with one `loadSiteForMembers(ctx, siteId, userId) -> { site, role }` that throws NOT_FOUND unless the role is owner or admin (owner on any plan). Email copy: subject `${inviterName} invited you to edit ${projectName} on Flowershow` for EDITOR, `${inviterName} invited you to help run ${projectName} on Flowershow` for ADMIN; the body sentence follows the same split. Invite page and banner redirect to `dashboardSitePath(siteId, access)`; `invite-copy.ts` says "invited you to edit" or "to help run" from `view.role`, and has a message for `inviter_lost_access`.

- [ ] **Step 4: Run tests and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit server/api/routers "app/(cloud)/dashboard/invite" && pnpm exec tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(members): invite with a role, setRole, admin rules, inviter ceiling at accept"
```

---

### Task 7: Dashboard by role, and the grep guard

**Files:**
- Modify: `apps/flowershow/server/api/routers/user.ts:19-112`, `apps/flowershow/app/(cloud)/dashboard/page.tsx:59-90`, `apps/flowershow/components/dashboard/site-card.tsx`, `components/dashboard/site-tabs.tsx`, `components/dashboard/members-panel.tsx`, `app/(cloud)/dashboard/site/[id]/site-tabs-layout.tsx`, `.../settings/layout.tsx`, `.../members/layout.tsx`, `.../history/layout.tsx`, `.../annotations/layout.tsx`, `.../analytics/page.tsx:40-50`, `.../history/page.tsx`, `.../members/page.tsx`, `.../settings/page.tsx:33-36`
- Create: `apps/flowershow/components/dashboard/leave-site-button.tsx`, `apps/flowershow/lib/site-role-literals.test.ts`
- Test: `components/dashboard/site-card.test.tsx`, `site-tabs.test.tsx`, `server/api/routers/__tests__/user.test.ts`, `app/(cloud)/dashboard/site/[id]/analytics/page.test.tsx`, `.../settings/page.test.tsx`, new `components/dashboard/members-panel.test.tsx`

**Interfaces:**
- Consumes: Task 3 predicates, `memberAccess`, `dashboardSitePath`, `canManageMember`, `INVITABLE_ROLES`; Task 6 `siteMember.list`, `setRole`, `invite`, `myRole`, `leave`.
- Produces: `DashboardSite.role: SiteAccess` (was `'owner' | 'editor'`) and `lapsed: boolean`; `SiteTabsLayout` prop `need: 'publish' | 'admin'`; `SiteTabs` prop `access: SiteAccess`; `MembersPanel` props `role: 'owner' | 'admin'`, members and invites with `role`, `actions.setRole(userId, role)`, `actions.invite(email, role)`; `<LeaveSiteButton leave={() => Promise<MemberActionResult>} />`.

- [ ] **Step 1: Write the failing tests**

```ts
// site-tabs.test.tsx
it('editor sees History and Annotations only', ...)    // access 'editor': no Settings, Analytics, Members links
it('admin sees every tab', ...)
// site-card.test.tsx
it('shared admin card links to settings with an Admin badge', ...)
it('shared editor card links to history with an Editor badge and no people line', ...)
// user.test.ts
it('getSites returns access roles and filters members to publishing roles', ...)  // where.OR[1] === { members: { some: { userId, role: { in: ['ADMIN','EDITOR'] } } } }
it('a lapsed admin row is role admin with lapsed true', ...)                       // FREE site, ADMIN row -> { role: 'admin', lapsed: true }
// members-panel.test.tsx
it('owner sees a role dropdown for admins and editors', ...)
it('admin sees a dropdown for editors only; admins and the owner are plain text', ...)
it('invite form has a role picker with Editor (default) and Admin', ...)
// analytics/page.test.tsx and settings/page.test.tsx
it('editor gets notFound', ...)
```

```ts
// lib/site-role-literals.test.ts
const FORBIDDEN = /[!=]==\s*['"](editor|lapsed_editor)['"]|['"]lapsed_editor['"]|\bcanManageSite\b|role:\s*['"]EDITOR['"]/;
it('no stale role literal outside lib/site-authz.ts', () => {
  const offenders = sourceFiles(['app', 'lib', 'components', 'server', 'middleware.ts'])  // same walker as lib/privacy-mode.test.ts
    .filter((f) => !f.endsWith('lib/site-authz.ts') && !/\.test\.tsx?$|__tests__/.test(f))
    .filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')));
  expect(offenders).toEqual([]);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd apps/flowershow && pnpm vitest run --project=unit components/dashboard server/api/routers/__tests__/user.test.ts "app/(cloud)" lib/site-role-literals.test.ts`
Expected: FAIL; the literal test lists `dashboard/page.tsx`, `site-card.tsx`, `user.ts` and any others.

- [ ] **Step 3: Implement.**
  - `user.getSites`: member branch `role: { in: [...PUBLISH_ROLES] }`, select `siteAuthzSelect(callerId)`. Owned rows: `role: 'owner'`. Member rows: `role = memberAccess(row.members[0].role)` computed directly from the row (not from `siteRole`, which returns `lapsed`), and `lapsed = !getEntitlements(row).isPaid`. Sort owned first by `role !== 'owner'`.
  - Dashboard page: `shared = sites.filter((s) => s.role !== 'owner')`; people numbers requested only for ids where `roleAllows(s.role, 'admin')`.
  - Site card: badge text from a `{ admin: 'Admin', editor: 'Editor' }` map; link `dashboardSitePath(site.id, site.role)`; people line only for admin and owner.
  - `SiteTabsLayout({ params, children, need })`: 404 unless `need === 'admin' ? canAdminSite : canPublishToSite`; pass `access` to `SiteTabs`. Settings and members layouts pass `need="admin"`, history and annotations `need="publish"`; analytics page uses `canAdminSite`.
  - `SiteTabs`: Settings, Analytics and Members only when `roleAllows(access, 'admin')`; the active-tab fallback is History for editors.
  - Members page: copy "Admins manage settings and members and can invite people. Editors publish and moderate annotations. Only the owner can change an admin, billing, the domain or delete the site."; passes `setRole` and the role-aware `invite` server actions; `isPremium` from `getEntitlements(site).isPaid`.
  - Members panel: invite form for owner and admin with a `<select aria-label="Role">` of `INVITABLE_ROLES` (labels Editor, Admin; default Editor); each member row shows a `<select aria-label="Role for <username>">` when `canManageMember(role, m.role)` and plain text otherwise; Remove under the same rule; pending invites show their role, with Revoke when `canManageMember(role, i.role)`; the leave block becomes `<LeaveSiteButton>` for admins.
  - History page: calls `siteMember.myRole`; renders `<LeaveSiteButton>` for non-owner members (the editor's only way to leave).
  - Settings page: role from `siteMember.myRole` instead of `list`.

- [ ] **Step 4: Run tests, lint and typecheck**

Run: `cd apps/flowershow && pnpm vitest run --project=unit && pnpm exec tsc --noEmit && pnpm lint`
Expected: PASS, the literal test reports no offenders.

- [ ] **Step 5: Commit**

```bash
git commit -am "feat(dashboard): admins see settings, analytics and members; editors see history and annotations"
```

---

### Task 8: Playwright: non-admins cannot invite or change roles

**Files:**
- Modify: `apps/flowershow/e2e/helpers/seed.ts` (constants, `seed`, `teardown`), `apps/flowershow/playwright.config.ts` (new project, `chromium` `testIgnore`, teardown dependency), `apps/flowershow/e2e/specs/mcp-oauth-consent.spec.ts` (use the shared sign-in helper), `apps/flowershow/e2e/README.md`
- Create: `apps/flowershow/e2e/helpers/auth.ts`, `apps/flowershow/e2e/helpers/trpc.ts`, `apps/flowershow/e2e/specs/site-roles.spec.ts`

**Interfaces:**
- Produces: `ROLES_SITE = { id: 'e2e-roles-site-id', projectName: 'e2e-roles-site' }` (PREMIUM, owner `TEST_USER`, `configJson: { annotations: true }`, no fixtures uploaded); `ROLES_ADMIN`, `ROLES_ADMIN_2`, `ROLES_EDITOR` users (`id`, `username`, `email`, `name`), seeded as `SiteMember` rows with `ADMIN`, `ADMIN`, `EDITOR`; `resetRolesSiteMembers(): Promise<void>` (re-upserts those three rows with their roles, deletes invites on `ROLES_SITE`, restores `customDomain: null`). `signInAs(context: BrowserContext, user: { id; username; email; name }): Promise<void>` (the encoded next-auth JWT cookie from `mcp-oauth-consent.spec.ts`). `trpcMutation(page: Page, path: string, input: unknown): Promise<{ status: number; code?: string }>` posting `{"0":{"json":input}}` to `${CLOUD}/api/trpc/${path}?batch=1` and returning the HTTP status and `error.json.data.code`.

- [ ] **Step 1: Write the spec** (`test.describe.configure({ mode: 'serial' })`, `beforeEach(resetRolesSiteMembers)`; `CLOUD` and dashboard paths as in `mcp-oauth-consent.spec.ts` and `site-card.tsx`)

```ts
const refused = (res: { status: number; code?: string }) => {
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(['FORBIDDEN', 'NOT_FOUND']).toContain(res.code);
};
const memberRole = async (userId: string) =>
  (await getPrisma().siteMember.findUnique({ where: { siteId_userId: { siteId: ROLES_SITE.id, userId } } }))?.role;

test.describe('as an editor', () => {
  test.beforeEach(({ context }) => signInAs(context, ROLES_EDITOR));
  test('sees History and Annotations, not Settings or Members', async ({ page }) => {
    await page.goto(`${CLOUD}/site/${ROLES_SITE.id}/history`);
    await expect(page.getByRole('link', { name: 'History' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Members' })).toHaveCount(0);
  });
  test('settings, members and analytics pages are not found', async ({ page }) => {
    for (const tab of ['settings', 'members', 'analytics']) {
      await page.goto(`${CLOUD}/site/${ROLES_SITE.id}/${tab}`);
      await expect(page.getByText(/not found|404/i).first()).toBeVisible();
    }
  });
  test('cannot invite, change roles, remove or change settings through the API', async ({ page }) => {
    refused(await trpcMutation(page, 'siteMember.invite', { siteId: ROLES_SITE.id, email: 'new@example.com', role: 'EDITOR' }));
    refused(await trpcMutation(page, 'siteMember.setRole', { siteId: ROLES_SITE.id, userId: ROLES_EDITOR.id, role: 'ADMIN' }));
    refused(await trpcMutation(page, 'siteMember.remove', { siteId: ROLES_SITE.id, userId: ROLES_ADMIN.id }));
    refused(await trpcMutation(page, 'site.update', { id: ROLES_SITE.id, key: 'enableSearch', value: 'true' }));
    expect(await memberRole(ROLES_EDITOR.id)).toBe('EDITOR');
    expect(await memberRole(ROLES_ADMIN.id)).toBe('ADMIN');
    expect(await getPrisma().siteInvite.count({ where: { siteId: ROLES_SITE.id } })).toBe(0);
  });
  test('cannot change annotation settings over REST with the session cookie', async ({ page }) => {
    const res = await page.request.patch(`${CLOUD}/api/sites/id/${ROLES_SITE.id}/annotations/settings`, { data: { annotations: false } });
    expect([401, 403]).toContain(res.status());
    expect((await getPrisma().site.findUnique({ where: { id: ROLES_SITE.id } }))?.configJson).toMatchObject({ annotations: true });
  });
});

test.describe('as an admin', () => {
  test.beforeEach(({ context }) => signInAs(context, ROLES_ADMIN));
  test('sees role dropdowns for editors only', async ({ page }) => {
    await page.goto(`${CLOUD}/site/${ROLES_SITE.id}/members`);
    await expect(page.getByLabel(`Role for ${ROLES_EDITOR.username}`)).toBeVisible();
    await expect(page.getByLabel(`Role for ${ROLES_ADMIN_2.username}`)).toHaveCount(0);
  });
  test('promotes an editor to admin from the dropdown', async ({ page }) => { /* select Admin, expect toast, memberRole(ROLES_EDITOR.id) === 'ADMIN' */ });
  test('admin calls that must be refused', async ({ page }) => {
    expect((await trpcMutation(page, 'siteMember.setRole', { siteId: ROLES_SITE.id, userId: ROLES_ADMIN_2.id, role: 'EDITOR' })).code).toBe('FORBIDDEN');
    expect((await trpcMutation(page, 'siteMember.remove', { siteId: ROLES_SITE.id, userId: ROLES_ADMIN_2.id })).code).toBe('FORBIDDEN');
    refused(await trpcMutation(page, 'site.update', { id: ROLES_SITE.id, key: 'customDomain', value: 'evil.example.com' }));
    refused(await trpcMutation(page, 'site.delete', { id: ROLES_SITE.id }));
    expect(await memberRole(ROLES_ADMIN_2.id)).toBe('ADMIN');
    const site = await getPrisma().site.findUnique({ where: { id: ROLES_SITE.id } });
    expect(site).not.toBeNull();
    expect(site?.customDomain).toBeNull();
  });
  test('settings has no Billing, Danger Zone, GitHub or Custom Domain', async ({ page }) => { /* #billing, #danger, #github absent; no "Custom Domain" form */ });
});

test.describe('as the owner', () => {
  test.beforeEach(({ context }) => signInAs(context, TEST_USER));
  test('demotes an admin to editor', async ({ page }) => { /* dropdown on ROLES_ADMIN_2 -> Editor; memberRole === 'EDITOR' */ });
});
```

`site.delete` takes `{ id }` (`routers/site.ts:818-819`).

- [ ] **Step 2: Seed, project and helpers.** Seed the three users (delete-then-create by id and username, as for `TEST_USER`), `ROLES_SITE`, and the member rows; teardown deletes the three users. New project `site-roles` (`baseURL` = `CLOUD`, `testMatch: ['**/site-roles.spec.ts']`, `dependencies: ['setup']`), added to `chromium` `testIgnore` and to `teardown.dependencies`. README: the project and the run command.
- [ ] **Step 3: Run against the dev stack**

Run: `cd apps/flowershow && npx playwright test --project=setup && npx playwright test --project=site-roles --no-deps && npx playwright test --project=chromium --no-deps mcp-oauth-consent`
Expected: all pass. Then temporarily make `siteMember.setRole` skip `canManageMember` and confirm `admin calls that must be refused` fails; revert.

- [ ] **Step 4: Commit**

```bash
git commit -am "test(e2e): editors cannot invite or change roles; admins cannot touch other admins or owner settings"
```

---

### Task 9: Docs page, ADR, CONTEXT and changelog

**Files:**
- Modify: `content/flowershow-app/docs/reference/collaborators.md`, `content/flowershow-app/docs/agents/mcp.md:60,108`, `CONTEXT.md:32-37`, `docs/adr/0016-site-membership-and-roles.md` (amendment section), `packages/api-contract/README.md` and `apps/cli/README.md` only if they describe `role` values
- Create: `content/flowershow-app/changelog/2026-12-XX-admins-and-editors.md` (date = merge day), `content/flowershow-app/assets/members-roles.webp` (~1440px)

- [ ] **Step 1: Collaborators page** (use the `write-tutorial` skill's rubric). Retitle "Invite people to a site" (description: invite people as admins or editors). Replace "What editors can do" with an Owner | Admin | Editor table built from Global Constraints. New sections: **Choose a role** (picker on invite; change later from the Members list; admins can make admins; only the owner changes or removes an admin), **Existing editors** ("Editors invited before <date> are now admins, so nobody lost access; make someone an editor to limit them to publishing"); the trust note covers both roles (editors publish `config.json`, which carries head code, analytics and annotation settings). Update Leave ("editors: the **Leave site** button on the History tab; admins: on the Members tab"), the troubleshooting lines that say "editors", and the limits line ("20 members"). `fl` section: `fl list` still shows `Role: editor` for every shared site.
- [ ] **Step 2: MCP page**: `list-sites` row mentions `access` (`owner`, `admin` or `editor`); line 60 says "as an admin or editor".
- [ ] **Step 3: CONTEXT.md and ADR 0016.** CONTEXT: the Site Member entry lists admin and editor with the split above; `_Avoid_` drops "admin". ADR 0016 gets an "Amended 2026-12 (private sites PR 1)" section: ladder, `canPublishToSite` and `canAdminSite` replace `canManageSite`, lapsed via `getEntitlements(...).isPaid`, REST `role` frozen at `owner | editor` with `access` alongside, inviter ceiling, rollout order (PR 1a, migration, PR 1).
- [ ] **Step 4: Changelog entry.** Title "Make someone an admin or an editor"; intro: admins help run a site (settings, analytics, people), editors only publish and moderate annotations; bullets: role picker on invite and in the Members list; existing editors are now admins; only the owner changes an admin; `fl` and AI tools keep working. Link `[[collaborators|Invite people to a site]]`. Screenshot of the Members tab with the role dropdowns, from a throwaway `fl` preview site or production after deploy, `image:` in frontmatter. Check for an open entry from the last few days on the same theme first (AGENTS.md "Extend before you add").
- [ ] **Step 5: Commit**

```bash
git commit -am "docs: admin and editor roles, ADR 0016 amendment, changelog"
```

---

### Task 10: Full verification, review and PR 1

- [ ] **Step 1:** `pnpm turbo build --filter=@flowershow/api-contract && pnpm lint && pnpm test` at the repo root. Expected: PASS.
- [ ] **Step 2:** e2e: `cd apps/flowershow && npx playwright test --project=setup && npx playwright test --project=site-roles --project=chromium --project=password-protection --no-deps`. Expected: all green.
- [ ] **Step 3: Released-client check.** With `fl` 2.11 (the released binary, not the repo build) logged in as a seeded admin of `ROLES_SITE`: `fl list` shows it under "Shared with you" as `owner/name`, `Role: editor`; `fl --name e2e-roles-site ./tmp` (bare name) does not target it. Paste the output into the PR.
- [ ] **Step 4: Security review** per AGENTS.md checklist: every `siteMember` mutation re-derives the caller's role server-side; no client-sent role is trusted beyond the zod enum; `access` reveals only the caller's own role; contract `security` unchanged.
- [ ] **Step 5: Open the PR** "Admin and editor roles (private sites PR 1)". Body: what admins and editors can do; that it requires the Task 2 migration to be live on production first (link it); the `fl` check output; `flowershow-dbg.18`; the session link line.
- [ ] **Step 6: Independent review** per `docs/agents/review.md` on **opus** (access-control change): brief = spec, this plan, PR diff; ask it to break the role rules and the old-client compatibility. Log the report as a PR comment, fix what matters, log the rest as beads.
- [ ] **Step 7:** confirm production has 0 `EDITOR` rows (Task 2 Step 4); `gh pr checks <n> --watch` until green; merge on green CI plus review. Close `flowershow-dbg.18` linking PR 1a, the migration PR and PR 1; `bd dolt push`.

---

## Self-review

- **Spec coverage.** Roles ladder and storage: Tasks 1, 3. Predicates, deleted `canManageSite`, direct comparisons, three membership queries, grep test, `SITE_UPDATE_KEY_ROLE`: Tasks 3 to 5, 7. Compatibility (`role` frozen, `access`, viewers left out of lists): Task 4, checked live in Task 10. Invites (role picker, inviter ceiling, refuse existing member, email names the role, editors land on history): Task 6. Dashboard (role badge, editor tabs, admin settings without owner sections): Task 7. Premium via `getEntitlements`, lapsed for every role, owner member actions without Premium: Tasks 3, 6. Migrations: Task 1 (enum values), Task 2 (data, gated), reordered before PR 1 as stated under "Rollout order". Docs and changelog: Task 9. Left to PR 2 on purpose: `VIEWER` default, `MEMBERS`, viewer and commenter in the picker, member cap 50, `/me` returning the role, commenter gate on annotations, `canReadSite` in the handshake, lapsed banner.
- **Step scan.** Each code step names its file, signature and values.
- **Type consistency.** `SiteRole`, `SiteAccess`, `SiteNeed`, `restRole`, `memberAccess`, `canManageMember`, `inviteWithinCeiling`, `dashboardSitePath`, `INVITABLE_ROLES`, `PUBLISH_ROLES` are defined in Task 3 and used under the same names in Tasks 4 to 8; `access` has the same five values in the contract, MCP and `DashboardSite.role`. Task 1's fixed `ADMIN` writes are replaced by `invite.role` and the chosen role in Task 6; the grep guard (Task 7) bans `role: 'EDITOR'` but not `'ADMIN'`.
- **Review Focus.** Each of the five lines names its test and owning task (renumbered after the reorder).
- **Proportion.** Code blocks are tests and the SQL; bodies are left to the implementer.
