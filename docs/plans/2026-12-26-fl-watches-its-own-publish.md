# fl watches its own publish

Bead: flowershow-5cr.5. Status lives in the bead.

## Problem

`GET /api/sites/id/:siteId/status` reports the site's newest publish. If another publish of the same site starts while `fl` waits (a second `fl`, the Obsidian plugin, a chat, the dashboard), `fl` reports that one's result.

Reproduced on production with a throwaway site: 43 files, one with invalid frontmatter. Alone, `fl` names the error and exits 1. With an unrelated one-file publish started just after the upload, `fl` says "All files processed successfully" and exits 0.

Files that a newer publish cancelled also count as published.

## Change

1. **Contract:** the status route takes an optional `publishId` query parameter.
2. **Route:** with `publishId`, look up that publish, always together with the site id, and answer 404 if the site has no such publish. It needs a valid login (401 otherwise): the public answer lists no files and counts cancelled ones as done, so `fl` would take it for a success if its login lapsed while it waits. Without `publishId`, nothing changes, so released versions of `fl` and the plugin keep working. The access checks run first, as today.
3. **`fl`:** all four places that wait pass the `publishId` from the `/sync` response. A new site's upload returns it too. If the response has none, `fl` asks as before.
4. **Cancelled files:** `fl` lists them as overtaken by another publish or a deletion and exits non-zero, because this publish can't confirm them. It says to check the site before publishing again, because that could put an older version back.

An older server ignores the parameter, so a new `fl` works with it as before.

## Tests

- Route: the given publish is used, scoped to the site; an unknown one is a 404; no login is a 401; no parameter means the newest.
- `fl`: sends its own id for a new site, an existing one, `fl sync` and `--anon`; reports its own error while a newer publish succeeds; cancelled files give a non-zero exit and are named.
- After the deploy: repeat the reproduction on a throwaway site with a built `fl`.

## Not in scope

The Obsidian plugin (its own repository), the dashboard's publish state, publishing from a chat (same bug, own bead) and the worker changing a cancelled file back to success when its upload arrives late (own bead).
