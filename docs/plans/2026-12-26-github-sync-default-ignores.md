# GitHub sync uses the same default skip list as fl

Beads: `flowershow-c0f7` follows on from this. PR #1654.

## UX note

**Who puts these files there, and why.** People who publish a repository that is also something else: an Obsidian vault with a site generator's settings in `.env`, a project with `node_modules` or build output, a folder with a stray `debug.log`. Almost always by accident. They think of the site as "my notes", not "every file in the repository". A few do it on purpose: a page that loads a script from `node_modules`, or a folder of pages that happens to be called `build`.

**What they see today.** Nothing. `fl` leaves these files out without a word, and GitHub sync publishes them without a word.

**What they will see.** One line under the sync in **History**, and the same line when `fl` publishes:

> Skipped 3 (default list): .env (removed from your site), debug.log, node_modules/. How to publish them

- A folder counts once, with its path, so `node_modules/` is one entry, not 4,000.
- At most five names, then "and 12 more". Files being removed come first.
- `.gitignore`, `.DS_Store` and similar are left out of the line unless they are being removed, or it would appear on nearly every sync and people would stop reading it.
- What someone excluded themselves (`contentExclude`, or `.gitignore` for `fl`) isn't listed. They know.

**What could surprise them.**

- *Files that were online disappear.* This is the big one, most of all for a folder of real pages called `build`, `dist` or `coverage`. It happens at the next push after release, not at release. The line says "removed from your site", and the repository isn't touched.
- *Adding only `/build` to `contentInclude` hides the rest of the site*, because an include list means "only these". The docs give the full line to copy: `["/", "/build"]`.
- *`/` alone doesn't bring them back.* Someone who already lists `/` hasn't asked for `node_modules`.

**How they undo it.** Name the file or folder in `contentInclude` in `config.json` and push. It works for everything on the list, `.env` included, and the same way in `fl`.

## Code

- `packages/core/src/default-skips.ts`: the list and `skippedByDefault(path, contentInclude)`. A test compares the list with the one in the Go code.
- Sync worker: `isPathVisible` also checks the list, so uploads and removals agree. `plan-sync` writes the line to a new empty-by-default column, `Publish.note`. If that write fails, the sync carries on.
- History shows `note`. `fl` prints the line and reads `contentInclude` for listed files.

Not included: dashboard uploads, Obsidian and other tools that send files themselves.

## For the branches that come after

- **#1649** (content settings): its `leavesFiles` check should count a file as left out when `skippedByDefault(sitePath, include)` returns something.
- **#1652** (AI agent folders): add its names to the list in `default-skips.ts` and in `files.go` instead of a second filter.
