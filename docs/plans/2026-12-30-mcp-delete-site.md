# Delete a site from the connector (flwrprd-4oi.5.9)

**Problem.** The connector at `/api/mcp` can remove files (`publish` with `delete`) but not a site. Asked to "delete that site", the AI empties it and reports that the empty site is still in the account. It can't say where to delete it. Found while testing the published ChatGPT plugin on 2026-12-30.

**Change.** A sixth tool, `delete-site`, for signed-in callers.

## What it does

- **Who.** Signed in, and the site's owner. An admin or editor of someone else's site, an unclaimed anonymous site and a missing site all get the same "not found among the sites you own" answer, so the tool can't be used to find out which sites exist.
- **Two calls.** Called with `siteId` only, it deletes nothing. It answers with the site's name, address, file count and a `confirmToken`, and tells the AI to show the site to the user and ask. It deletes only when called again with that `confirmToken`.
  - The token is signed by the server for this user and this site and lasts 15 minutes. It can't be made up or taken from `list-sites` or `list-files`, so the first call can't be skipped.
  - A missing, wrong or expired token deletes nothing and returns a fresh one.
- **Sites it won't delete.** A site with a custom domain, a subscription of its own that is still live (`isLiveSiteStatus`), or people invited to it (`SiteMember` rows, or `SiteInvite` rows that haven't expired) is refused with the dashboard link (`https://<cloud domain>/site/<id>/settings#danger`).
  - The dashboard warns about a live subscription and offers to cancel it before deleting. `DELETE /api/sites/id/:siteId` does not, so a paid site deleted through it would keep billing.
  - A site that is Premium through an Unlimited or Ultra account, or once had a subscription that is now cancelled, has no billing of its own and can be deleted.
- **Deleting.** `deps.deleteSite` makes the checks above with Prisma, then calls the existing route handler `DELETE /api/sites/id/:siteId` in-process, the way `publish` calls the sync route (`internalRequest`, which gains `'DELETE'`). The route checks ownership again, removes the files and search index and deletes the row. No second copy of the deletion steps.
  - The route deletes files before the row. If it answers 500, the tool says that files may already be gone and that the same call can be repeated.
  - The route records `site_deleted` with `client_type: 'mcp'` for these calls, as the sync route does for publishes.
- **Result.** `{ siteId, name, url, fileCount, deleted, confirmToken?, message }`. The first call is not an error (`deleted: false`), so the AI doesn't report a failure. The file count comes from `loadServerFileState`, like `list-files`, so a site emptied a moment ago shows 0.
- **Tool metadata.** `destructiveHint: true`, `readOnlyHint: false`, `idempotentHint: false`, `openWorldHint: true` (it takes a public address offline, like `publish` puts one up); `SIGNED_IN_ONLY`; added to `ACCOUNT_TOOLS`, so an anonymous call asks for sign-in like the other account tools. Status lines are neutral ("Checking the site…", "Done"), because the first call deletes nothing.
- **Pointers.** `ACCOUNT_PUBLISH_DESCRIPTION` and `LAZY_SIGN_IN` each gain a short pointer to `delete-site`, so the AI stops emptying a site when asked to delete it.

## What the confirmation is and isn't

The token proves that the first call happened: the AI was shown the site's name and file count and was told to ask the user. It does not prove that the user was asked. No server-side check can, since the server never talks to the user. ChatGPT and Claude also ask the user before running a tool marked destructive.

The token is a JWT (HS256, `jsonwebtoken`, already used for claim tokens) with the user as subject and the site id as a claim. Its key is derived from `ANONYMOUS_JWT_SECRET` with a fixed label, so it can't be confused with a claim token or an anonymous ownership token in either direction.

## Permission

The tool uses the existing `sites:write` scope. A new scope would make every connected user reconnect, and on OpenAI a change of scopes is a staged MCP update with a new review.

- Apps people have already connected gain the ability to delete sites without a new consent screen, and a reconnect skips the screen too. They can already remove every file on those sites (`replaceWholeSite`), so the new part is losing the site's address and settings.
- The consent page (`app/(cloud)/oauth/consent/page.tsx`) lists "delete sites you own" from now on.

## Not in this change

- Deleting an unclaimed anonymous site with its claim token. Those sites delete themselves after 7 days.
- Deleting sites with a custom domain, a live subscription or invited people. They stay in the dashboard.
- A change to the contract. `DELETE /api/sites/id/:siteId` keeps its request and response.
- The Flowershow skill, the plugin READMEs and the OpenAI listing's "capabilities" in flowershow/skills. Changing the plugin folder starts a new scan of the Claude plugin while its review is open, and the OpenAI listing needs a new ZIP and review; bead flwrprd-4oi.5.10.

## Steps

1. `lib/mcp/server.ts`: `DeleteSiteResult` type, `deleteSite` on `McpDeps`, `ACCOUNT_TOOLS`, the tool, the two pointers, the doc comment on `createFlowershowMcpServer`.
2. `lib/mcp/deps.ts`: `deleteSite`, the token helpers; `internalRequest` accepts `'DELETE'`.
3. `app/api/sites/id/[siteId]/route.ts`: `client_type: 'mcp'` for in-process calls.
4. `app/(cloud)/oauth/consent/page.tsx`: one list item.
5. Tests.
   - `lib/mcp/deps.test.ts`: a non-owner (admin of a Premium site), an unclaimed anonymous site and a missing site get 404 and the route is not called; custom domain, live subscription (`past_due`) and invited people are each refused with the dashboard link; a cancelled subscription is allowed (the plan itself is no longer looked at); no token returns `deleted: false` with a token and the route is not called; a made-up token, another user's token, another site's token, a claim token and an expired token all delete nothing; the token from the first call deletes, calling the route as that user for that site; a 500 from the route says the call can be repeated.
   - `lib/mcp/server.test.ts`: the tool is listed for signed-in callers and for anonymous callers who can sign in, not for plain anonymous ones; an anonymous call asks for sign-in and never reaches `deps.deleteSite`; the first call's text tells the AI to ask and names the site; the confirmed call reports the deletion; an `ApiError` message reaches the model.
   - `app/api/mcp/route.test.ts`, `app/api/mcp/oauth.test.ts`: tool lists. `lib/mcp/partial-publish.test.ts`: mock the DELETE route, which `deps.ts` now imports.
6. Docs: the Tools table and the "remove a page" paragraph in `content/flowershow-app/docs/agents/mcp.md`; the connector section of `content/flowershow-app/privacy.md`; changelog entry.
7. After merge: check `tools/list` on production, delete a throwaway site through ChatGPT signed in as the review account, and **Rescan** in the OpenAI portal so the new tool goes live.

## Risks

- **Directories.** OpenAI holds a new tool until its scan passes; the five existing tools stay live. Claude's automatic check sees the tool at the next connector resubmit. A destructive tool that needs sign-in and is annotated as destructive is within both policies, but neither check can be run in advance.
- **`publish` description changes again**, one day after #1691. OpenAI's scan reviews that too; if held, the approved wording stays live.
- **Hard to undo for the user, by design.** A deleted site's files are gone. Merge is Ola's call.

## Plan review (2026-12-30)

An independent review found one blocker and four things to fix; all are in the text above.

- **Blocker:** confirming with the site's name could be done in one call, because `list-sites` returns the name. Replaced by the server-signed `confirmToken`. The review suggested a file count instead; a count can be guessed (most sites published from a chat have one file), a token can't.
- "Has a subscription row" refused sites whose subscription was cancelled long ago: now `isLiveSiteStatus`.
- "Plan other than FREE" refused every site on an Unlimited or Ultra account: dropped. Invited people added as a reason instead.
- A 500 from the route can mean files are gone and the row is not: the tool says so.
- Two test files (`route.test.ts`, `partial-publish.test.ts`) and `privacy.md` were missing from the steps.

## Code review (2026-12-30)

An independent review of the branch found no blockers and no way for anyone but the owner to delete a site, or to delete in one call. Fixed from it:

- **The dashboard only offered to cancel an `active` subscription.** A `past_due` or `trialing` site sent there by this tool would be deleted with its subscription still billing. `delete-site-form.tsx` now offers it for every status that can still bill.
- **Pending invites weren't counted** as "people invited". They are now.
- **Docs said the site is deleted "only after you say yes".** The server can't enforce that; they now say the AI asks you to confirm first.
- **Apps connected earlier gain deletion without a new consent screen.** The changelog says so, with the Revoke link.
- The token lasts 15 minutes, not an hour, so a delete the user declined doesn't stay open. The site's name is JSON-quoted in text the model reads.

Not fixed here (existing, outside this change): `DELETE /api/sites/id/:siteId` (used by `fl`) and the dashboard's `site.delete` don't cancel a Stripe subscription themselves; only the dashboard form does, before calling delete. Bead flwrprd-gc0.
