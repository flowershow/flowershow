# GitHub sync uses the same default skip list as fl

Beads: `flowershow-c0f7` follows on from this. PR #1654.

## UX note

**Who puts these files there, and why.** People who publish a repository that is also something else: an Obsidian vault with a site generator's settings in `.env`, a project with `node_modules`, a folder with a stray `debug.log`. Almost always by accident. They think of the site as "my notes", not "every file in the repository". A few do it on purpose, such as a page that loads a script from `node_modules`.

**What they see today.** Nothing. `fl` leaves these files out without a word, and GitHub sync publishes them without a word.

**What they will see.** One line under the sync in **History**, and the same line when `fl` publishes:

> Skipped 3 by default: .env (removed from your site), debug.log, node_modules/. How to publish them

- A folder counts once, with its path, so `node_modules/` is one entry, not 4,000.
- At most five names, then "and 12 more". Files being removed come first.
- `.gitignore`, `.DS_Store` and similar are never in the line, or it would appear on nearly every sync and hide what matters.
- The line is amber when something is removed, grey otherwise.
- What someone excluded themselves (`contentExclude`, or `.gitignore` for `fl`) isn't listed. They know.

**What could surprise them.**

- *Files that were online disappear.* It happens at the next push after release, not at release. The line says "removed from your site", and the repository isn't touched.
- *A folder called `build`, `dist` or `coverage`* is still published by GitHub sync, though `fl` skips it: someone committed it, and it can hold real pages.
- *Adding only `/node_modules/mermaid` to `contentInclude` hides the rest of the site*, because an include list means "only these". The docs give the full line to copy: `["/", "/node_modules/mermaid"]`.
- *`/` alone doesn't bring them back.* Someone who already lists `/` hasn't asked for `node_modules`.

**How they undo it.** Name the file or folder in `contentInclude` in `config.json` and push. It works for everything on the list, `.env` included, and the same way in `fl`.

## Code

- `packages/core/src/default-skips.ts`: the list and `skippedByDefault(path, contentInclude)`. A test compares the list with the one in the Go code (the same, without `dist`, `build` and `coverage`).
- Sync worker: `isPathVisible` also checks the list, so uploads and removals agree. Each skipped name is recorded as a `PublishFile` with status `canceled` and the message "Skipped by default", so no migration is needed.
- History turns those rows into the line. `fl` prints the line and reads `contentInclude` for listed files.

Not included: dashboard uploads, Obsidian and other tools that send files themselves.

## For the branches that come after

- **#1649** (content settings): its `leavesFiles` check should count a file as left out when `skippedByDefault(sitePath, include)` returns something.
- **#1652** (AI agent folders): add its names to the list in `default-skips.ts` and in `files.go` instead of a second filter.
