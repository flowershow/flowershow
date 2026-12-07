# ADR 0016: Sites have one owner and optional editors; organisations come later

**Status**: Accepted (Teams phase 1, 2026-11)

## Context

A site has exactly one owner (`Site.userId`), so groups share a login or route everything through one person (GitHub #919). We need several people to manage one site without changing URLs, billing or existing sites, and without an owner check being missed in the many places that assume a single owner. Design: `docs/plans/2026-11-07-teams-phase1-site-collaborators-design.md`.

## Decision

- **Two roles.** The owner stays `Site.userId`, exactly one per site. An editor is a `SiteMember` row (`SiteMemberRole` has the one value `EDITOR`, so Admin can be added later). The owner is never a `SiteMember` row. The `SiteMember` and `SiteInvite` tables are additive, with no backfill: every existing site is an owner with zero members.
- **Per-site editors before organisations, on purpose.** Phase 1 solves "several people run this site" with no change to namespaces or Stripe. Organisations (one entity owning many sites, shared billing) wait for usage data. The design's "Phase 2 (organisations), decide later" section gives the trigger and how this model extends: `siteRole()` is the only place that changes.
- **All authorization goes through `lib/site-authz.ts`.** `canManageSite` is true for the owner, or for a member when `site.plan === PREMIUM`. `isSiteOwner` guards every owner-only action: custom domain, root directory, rename, the GitHub connection, inviting and removing, billing, deleting the site. The `canManageSite` site type requires `plan` and `members`, and `siteAuthzSelect(userId)` is the one way to load them, so a call site that forgets them is a compile error rather than a silent denial.
- **Premium gating.** Inviting and accepting need `site.plan === PREMIUM`; accept re-checks at accept time. Removing and revoking never do, so the owner can always clean up. When Premium lapses, memberships stay and editors lose access until the owner renews: REST, sync and MCP return 403 `premium_required`, never "site not found", and the dashboard shows the site greyed under "Shared with me".
- **Invites are bound to a verified email.** A random 32-byte token is stored only as its SHA-256 hash (like `AccessToken`) and expires after 14 days. At most 20 editors and 20 pending invites per site. Accepting needs the invited address to equal the signed-in account's email, and `User.emailVerified` to be set. A linked Google account alone doesn't count, as Google may not have verified the address. There is no "accept with this account anyway": a mismatched or unverified account gets a sign-in link to the invited address. So a forwarded link grants nothing.
- **`GET /api/sites` returns only owned sites unless called with `?includeShared=true`.** Released CLIs resolve a bare site name from this list, so returning shared sites by default could make them sync into someone else's site. Any other value is a 400. MCP `list-sites`, which has no such clients, always includes shared sites. Shared sites whose Premium has lapsed are left out of REST and MCP lists.
- **Member management is dashboard-only in phase 1** (tRPC `siteMember.*`). There are no REST or MCP endpoints for it.

## Consequences

- Lists return shared sites with `role` and the owner's username. The CLI addresses a shared site as `owner/name` or by a stored `siteId`, and a bare name only ever means the caller's own site, so a shared site with the same name can't be hit by accident.
- Tokens are unchanged: a CLI or PAT token acts as its user across every site that user can manage. Every request re-checks membership, so removal applies on the next request; a publish already in flight can still finish.
- Editors can overwrite each other: a replace-mode publish from a different folder deletes what isn't in it. Phase 1 records who published each run (`Publish.userId`) and documents the risk. A destructive-sync guard is planned for phase 1.5, with ownership transfer and resend.
- Editors can change custom head code and scripts, and turn password protection on or off, so an editor is a trusted colleague, not an anonymous contributor. (superseded below)
- Deleting annotations is now open to editors as well as the owner, amending ADR 0015.

## Amended 2026-12 (private sites PR 1)

- **Ladder.** `SiteMemberRole` gains `ADMIN` beside `EDITOR`. Roles are owner, admin, editor (viewer and commenter come later). Admins run the site: settings (except custom domain and root directory), password protection, members and analytics. Editors publish and moderate annotations. Existing editors were migrated to admins so nobody lost access.
- **Authorization.** `canPublishToSite` (owner, admin, editor) and `canAdminSite` (owner, admin) in `lib/site-authz.ts` replace `canManageSite`. `isSiteOwner` still guards custom domain, root directory, rename, GitHub, billing and delete.
- **Lapsed sites.** A member of a site that is no longer paid has the role `lapsed`, decided with `getEntitlements(...).isPaid`: no access until the owner pays again, and the owner keeps theirs.
- **Member management.** `canManageMember` lets the owner change or remove anyone. An admin can change or remove editors only: not admins, the owner or their own role (they can leave).
- **Inviter ceiling.** `inviteWithinCeiling`: an inviter can grant roles up to their own, so admins invite editors or admins and editors can't invite.
- **REST.** `role` stays frozen at `owner | editor` (anything not owner is `editor`) so released `fl` keeps working. A new `access` field carries the full role.
- **Rollout order.** PR 1a (code that tolerates the new enum value), then the data migration of editors to admins, then PR 1 (the role picker and the checks).

## Amended 2026-12 (private sites PR 2)

- **Ladder completed.** `SiteMemberRole` gains `VIEWER` and `COMMENTER` below `EDITOR`. The ladder is viewer < commenter < editor < admin < owner, ranked in `lib/site-authz.ts`; `roleAllows(role, need)` answers every "may this role do X" question for the needs `read`, `comment`, `publish` and `admin`, so no caller compares role names. A viewer reads; a commenter also creates, replies to and resolves annotations under their account name (the server takes the name from the account, never from the request).
- **Identity, then authorization, per request.** The site cookie (`__Host-fs_site_owner`, PR 2a) only identifies "user U on site S on host H"; it carries no role. `getSiteViewer` in `lib/site-viewer.ts` turns an account session or the site cookie into `{ userId, role }` with one memoised query, and every consumer (middleware, raw files, search, feeds, annotations, tRPC reads) derives the role at request time. Removing or demoting someone therefore applies on their next request. `lapsed` is still decided from `getEntitlements(...).isPaid`.
- **`MEMBERS`.** `PrivacyMode` gains `MEMBERS` (Only invited people): the gate admits members with `read` and nobody else; there is no password to check (`/login` answers 400). A signed-in member of any role also passes the `PASSWORD` gate without the password (ADR 0008 amendment).
- **Reader invites.** The invite API defaults to `VIEWER` (the dashboard picker starts at Viewer on a `MEMBERS` site, Editor otherwise), and the inviter ceiling is unchanged (owner and admins invite up to admin; editors cannot invite). Viewer and commenter invites addressed to the signed-in account's verified email are accepted inside the confirmed step of the site sign-in handshake, so a reader who goes straight to the site is let in without visiting the invite link; editor and admin invites still need the **Accept** click. `acceptInviteRow` is the one serializable transaction every accept path shares, and it re-checks email, plan, ceiling and the caps. Caps: 50 members and 20 pending invites per site.
- **Readers in the dashboard, not in tool lists.** `user.getSites` lists every membership, and a viewer's or commenter's card opens the site (they have no dashboard pages for it and cannot leave from the dashboard; the owner or an admin removes them). REST `GET /api/sites?includeShared=true` and MCP `list-sites` still return only `PUBLISH_ROLES` (admin, editor): a released `fl` would otherwise try to publish to a site its user may only read. The REST `role` field stays frozen at `owner | editor`; `access` carries the full role.
- **Email never on a site origin.** The members-only sign-in and no-access pages on the site host show the site name only and never the account's email, since the site's own HTML runs there. The confirmation page ("Continue to {host}?") that shows the email lives on the cloud host.
