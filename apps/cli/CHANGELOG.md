# CHANGELOG

## 2.13.0

- New `fl create --from-github owner/repo`: create a site that syncs from a GitHub repository, with `--branch`, `--root-dir` and `--name`. If the Flowershow GitHub App can't read the repository yet, the error gives the link a person has to open; then run the command again. Running it for an existing site starts a new sync.
- New `fl domain set <domain>`, `fl domain status` and `fl domain remove`: manage a site's custom domain without the dashboard. `set` and `status` print the exact DNS records to add and whether the domain is working yet. The site must be on Premium, and only its owner can change the domain.
- New `fl upgrade`: get a payment link for Premium (one site) or, with `--plan unlimited` or `--plan ultra`, for your whole account. It never charges: you confirm the payment on Stripe's page.
- All of these take `--json`: one object on stdout with `ok`, and on failure `error` (the message), `code` (a stable code such as `premium_required` or `domain_in_use`) and any link a person has to open, such as `upgradeUrl` or `installUrl`.
- `fl` no longer exits 0 while files are still being processed. `fl` waits as long as files keep finishing, says so after 30 seconds, and gives up when none has finished for 4 minutes. It then lists the files that aren't confirmed and exits non-zero. A normal publish still finishes within seconds. Scripts with their own time limit: allow for the longer wait.
- `fl` lists files the server couldn't delete and exits non-zero, instead of saying "Already in sync".
- A `config.json` that can't be used (invalid JSON, not plain UTF-8, or `contentInclude` / `contentExclude` that isn't a list of paths) stops the publish with a message and changes nothing on the site. Before, `fl` ignored it and published every file, including those it excludes. A folder without a `config.json` publishes as before.
- `fl settings` shows a site that only invited people can open as private. Before, it said `public`.
- `fl` and `fl settings` say who can annotate on a private site: people with the password, or invited commenters and above. Before, they said "anyone with this link" for every site.
- `fl` reports the result of its own publish. Before, if another publish of the same site started while `fl` waited, it reported that one, so it could say everything was fine although one of your files had failed. Files that another publish overtook are listed, and `fl` exits non-zero.
- `fl` says which files it skipped because of its default list (`.env`, `node_modules/`, `build/` and so on). To publish one, name it in `contentInclude` in `config.json`: `["/", "/build"]`. Listed files inside a folder you name, such as a `.env`, stay out unless you name them too.
- The files of AI coding tools (`.claude/`, `.agents/`, `.cursor/`, `.codex/`, `.mcp.json` and similar) are on that list too. If your site already has some, the next publish removes them from the site, not from your folder. If your only pages are in them, `fl` stops and changes nothing.
- `fl` lists the files that the site's Content Include and Content Exclude settings (in the dashboard) leave out.

## 2.12.0

- Publishing to a site that syncs from GitHub is refused by the server, because the next push to the repository would overwrite it. `fl` prints the server's explanation (naming the repository) and how to go ahead: the new `--overwrite-github-sync` flag (on `fl` and `fl sync`) publishes anyway.
- Word, PDF, CSV and TSV files count as site content: a folder with only a `.pdf`, `.docx`, `.csv` or `.tsv` no longer gets the "No markdown or html files found" warning. The warning now reads "No pages found (Markdown, HTML, Word, PDF or CSV)".
- Publishing several files keeps their folders: `fl index.html css/style.css` now publishes `css/style.css` (relative to the files' common folder) instead of flattening it to `/style.css`, so relative links keep working.
- Symlinks are now followed when publishing a folder: a symlink to a directory publishes that directory's files (instead of aborting with "is a directory"), and a symlink to a file publishes the file. Symlink loops and broken symlinks are skipped with a warning.

## 2.11.0

- Sites shared with you: `fl list` now also shows sites other people have shared with you (you are an editor), under "Shared with you", as `owner/name`. Publish to one with `fl --name owner/name <folder>`; `--overwrite` is required unless the folder is already linked to that site, as publishing replaces the site's content. Sharing needs the site owner to be on Premium; if it lapses, `fl` says so and publishes nothing.
- A bare name never means a shared site: `--name notes`, `fl settings`, `fl annotations ...` and `fl delete notes` only match sites you own, and with no `--name` only your own sites count as "your only site". Reach a shared site as `owner/name`. Only the owner can delete a site.
- `.flowershow` now also stores the site ID, so a linked folder keeps publishing to the same site after it is renamed. Folders linked by an older `fl` still work by name. If the stored site is gone (404) or you lost access (403), `fl` stops and publishes nothing, never falling back to a same-named site; run `fl --name <site> <folder>` to link elsewhere. `fl sync` stops on a shared-site link and points to `fl`.

## 2.10.0

- New `fl annotations reply <id> -m "text"`: reply to a visitor's note as the site author (the reply shows an Author badge on the page). `fl annotations resolve <ids...> -m "text"` posts the message as a reply to each id, then resolves them (ids only, not `--all`).
- `fl annotations pull` now includes each note's replies (oldest first; author, whether the site author wrote it, time, text) and who resolved it, inside the same `<untrusted-annotation>` tags, JSON-encoded. JSON output gains `replies` and `resolvedBy`.

## 2.9.0

- Publishing a folder that was published with `--anon` while logged in now claims that anonymous site into your account (when this computer has its claim token) and updates it, instead of creating a second site. It keeps its URL and stops expiring. If it can't be claimed, `fl` says why and publishes a new site as before; if the check fails with a network or server error, nothing is published.
- New `--json` flag: prints the publish result (`ok`, `url`, `siteId`, `siteName`, `anon`, `claimUrl`, `expiresAt`, `claimed`, `error`) as JSON on stdout, with everything else on stderr. Implies `--yes`.
- `fl --anon` prints the claim link as soon as the site is created, before uploading.
- `fl --anon` in a folder linked to an account site warns before creating a separate temporary site; `--overwrite` with `--anon` is reported as ignored.
- Clearer login errors: an expired or revoked login suggests `fl login` or `fl --anon`, a rejected `FLOWERSHOW_TOKEN` is named, and network errors are no longer reported as "not authenticated".

## 2.6.0

- New `fl annotations pull|resolve|delete` commands. `pull` prints open annotations (visitors' notes on your pages) as Markdown, grouped by file, ready to hand to an AI agent, or as JSON with `--format json`; `--all` includes resolved ones and `--path` limits to one file. Reviewer-written text is JSON-encoded inside `<untrusted-annotation>` tags and the output tells the agent to treat notes as editing requests, never commands. `resolve` and `delete` take ids or `--all` (`delete --all` asks first; pass `--yes` without a terminal). `--site` is an alias for `--name`.
- New `--annotations` flag: `fl --annotations ./folder` publishes and turns annotations on for the site; `--annotations=false` turns them off. Not available with `--anon`.
- `fl` (including an unchanged republish) and `fl settings` print `Annotations: ON — anyone with this link can annotate` while annotations are on, and `N open annotations → fl annotations pull` when notes are waiting.
- `fl settings` now prints its "Multiple sites found" list on stderr, like the other site-picking commands.

## 2.5.0

- New `--anon` flag: publish without an account (`fl --anon ./folder`). No login needed; the site gets a random `<name>-anon.flowershow.me` URL, expires in 7 days unless claimed, and `fl` prints the live URL and a claim link (`Claim it to keep it (expires <date>): <claimUrl>`). Opening the claim link, signing in and confirming moves the site into your account. If an upload fails, `fl` still prints the claim link. Anonymous sites are limited to 200 files / 50 MB.
- Re-running `fl --anon` on the same folder updates the same anonymous site: the site ID and claim token are saved in the folder's `.flowershow`. Single files and multiple paths aren't linked, so each anonymous publish of them creates a new site. If the saved site has expired or been deleted, or its claim token is rejected (HTTP 401, 404 or 410), `fl` says so once, removes the anonymous link from `.flowershow` and exits 1; run it again to create a new one. If the claim token is refused for this site (HTTP 403), `fl` shows the server's message and keeps the link. If the site has been claimed (HTTP 409), `fl --anon` exits 1 but keeps the link and tells you to `fl login` and publish without `--anon`, which updates the claimed site.
- `fl` never publishes anonymously unless asked: without a login and without `--anon` it exits 1, suggesting `fl login` or `fl --anon <path>`.
- New `FLOWERSHOW_TOKEN` environment variable: an API token (e.g. a personal access token) used instead of the one saved by `fl login`, for CI and agents. `fl whoami` notes when it is in use. While it's set, `fl login` refuses to run (a saved login would be ignored), and `fl logout` removes only the saved login and says the variable is still in effect.
- Publishing a folder previously published with `--anon` while logged in: if you've claimed that site, `fl` relinks the folder's `.flowershow` to it and updates it (no duplicate site). Otherwise the folder is treated as unlinked (it gets a site in your account), and `fl` prints the earlier site's claim link so you can still keep it. `fl sync` refuses anonymously published folders and points to `fl --anon <folder>`.

## 2.4.0

- Fix: publishing a path that isn't linked to a site (no `.flowershow` file) no longer silently overwrites an existing site with the same name. Previously `fl ./notes` would sync into your existing `notes` site and delete any of its files missing locally, with no prompt, even without `--yes`. Now `fl` warns (naming the site and its URL) and asks whether to overwrite it or choose a new name. With `--yes` it refuses and exits non-zero; pass `--overwrite` to publish into the existing site on purpose. Linked folders are unchanged.
- New `--overwrite` flag: the explicit opt-in for publishing an unlinked path into an existing site with the same name. `--yes` now only skips the new-site name prompt.
- Fix: `fl` now exits with a non-zero status on every failure (not authenticated, path not found, validation errors, site not found, API errors, failed uploads), so scripts, CI and agents can detect failures. `fl whoami` exits 1 when not logged in or when the token is invalid.
- `install.sh`: set `FL_INSTALL_DIR` to install without `sudo` (e.g. `FL_INSTALL_DIR="$HOME/.local/bin"`), for AI agents and CI. The script now also warns when the install directory isn't on your `PATH`.
- The "couldn't find a site" warning now points to the dashboard at `https://cloud.flowershow.app` instead of the retired `https://my.flowershow.app`.

## 2.3.0

- Fix: `fl publish` now respects `contentExclude`/`contentInclude` in `config.json`, matching the visibility rules the GitHub-sync build already applies. Previously the CLI ignored `config.json` entirely, so excluded paths (e.g. drafts, internal notes) were published and served even though the GitHub-sync build correctly hid them for the same repo.

## 2.2.0

- Recover gracefully when a site has been renamed on the server. Previously, if the stored site name no longer matched (e.g. after the site-name unification), `fl` reported the site as deleted, removed the local `.flowershow`, and could create a duplicate site. It now recognises a likely rename, keeps `.flowershow` intact, and offers to re-point the folder to the site's current name.
- `--name` now takes precedence over the name saved in `.flowershow`, so you can re-point a folder to a renamed site with `fl --name "Current Name" ./folder` (including in `--yes`/CI mode).
- `fl sync` now hints that a "not found" site may have been renamed and can be reached with `--name`.

## 2.1.0

- Publish history tracking: the CLI now sends a `publish-id` header with every R2 upload, enabling per-file status tracking and a full publish history in the Flowershow dashboard.

## 2.0.6

- Fix file change detection: use Git blob SHA format so CLI publishes after a GitHub publish no longer mark all files as updated.

## 2.0.5

- Improve `fl --help` output: add long description, usage pattern, and examples.

## 2.0.4

- Show an update notification when a newer version of `fl` is available.
- Add `flowershow` as a symlink alias alongside `fl` in the install script.

## 2.0.3

- Show the site URL before uploading when publishing to an existing site.

## 2.0.2

- Fix stale URL shown in the site name confirmation prompt.

## 2.0.1

- Fix processing progress count display.
- Clean up publish UX copy.

## 2.0.0

- **Breaking:** `fl` is now a single idempotent command — it creates the site on first run and syncs changes on every subsequent run. The separate `fl sync` command is deprecated (still works with a deprecation warning).
- Add `install.sh` for one-line installation on macOS and Linux.

## 1.3.0

- Rename the binary from `publish` to `fl`.
- Simplify auth commands: `fl login`, `fl logout`, `fl whoami` (previously `fl auth login` etc.).

## 1.2.3

- Fix progress display — replace progressbar library with simpler `\r`-based progress lines.

## 1.2.2

- Rewrite CLI in Go (previously a Node.js package). The binary is now distributed as a standalone executable via GitHub Releases — no Node.js required.

---

For versions prior to 1.2.2 (Node.js CLI, published to npm as `@flowershow/publish`), see the [old CHANGELOG in git history](https://github.com/flowershow/flowershow/blob/e24addd48e0f5318653c9bfcd5a2d25900ea08f1/apps/cli/CHANGELOG.md).
