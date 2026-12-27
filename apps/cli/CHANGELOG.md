# CHANGELOG

## 2.13.0

You, or an AI agent working for you, can now set up a whole site without opening the dashboard. `fl` is also more careful about what it publishes, and it tells you when something didn't work.

**Check before your next publish: some files may leave or join your site**

Your own files are never touched, only the copies on the site.

- **Folders of AI coding tools are no longer published:** `.claude/`, `.agents/`, `.cursor/`, `.codex/`, `.mcp.json` and similar. They can hold private notes, chat logs and keys. If your site already has some, your next publish removes them from it. If your only pages are in them, `fl` stops with an error and changes nothing. `CLAUDE.md`, `AGENTS.md` and a plain `skills/` folder are still published. To keep one, name it in `config.json`: `"contentInclude": ["/", "/.claude/skills"]`. If `config.json` already has a `contentInclude` list, just add the folder to it. If your list is in the dashboard, copy it into `config.json` and add the folder there; `"/"` would publish everything your list keeps off. If `fl` then says some files were left out, run it again.
- **Files you name in `contentInclude` in `config.json` are now published even if `fl` normally skips them**, such as `/build`. Before, naming them had no effect. Skipped files inside a folder you name, such as `.env` or logs, stay out unless you name them too. So does anything listed in `.gitignore`.
- **Lines starting with `!` in `.gitignore` now work more like they do in Git.** After `content/*`, the line `!content/public/` now publishes that folder; before, its files stayed out. A line such as `!build` no longer brings back `.env`, logs or other ignored files inside the folder. If you have a line such as `!.claude/`, that folder is still published, so remove the line if you don't want that.
- **Content Include and Content Exclude in the dashboard now apply to `fl` too.** Pages they leave out are removed from the site when you next publish the folder, and `fl` lists them. If your `config.json` has the same setting, that one counts. This happens on our servers, so it applies to older versions of `fl` as well, but only this one tells you why.

**Changed: check your scripts**

- **`fl` now waits until your files are really published.** Most publishes still take seconds. If no file finishes for 4 minutes, `fl` stops waiting, lists the files that aren't confirmed and exits with an error. Before, it could report success too early. If your script has its own time limit, allow for a longer wait.
- **Publish a site from one job at a time.** If two publishes of the same site overlap, the older one can now fail: `fl` lists the files it can't confirm and exits with an error. Before, it could show the other publish's result and hide a file of yours that failed.
- **`fl` tells you when a file couldn't be deleted** from your site and exits with an error, instead of saying "Already in sync".
- **A `config.json` that can't be read now stops the publish of a folder**, for example because of a missing comma, or a `contentInclude` that isn't a list. `fl` says what is wrong and changes nothing on your site. Before, it ignored the file and published everything, including files you had excluded. Once you fix the file, your next publish removes any pages it excludes from the site.
- **A folder called `create`, `domain` or `upgrade`** must now be published as `fl ./domain`, because these words are commands.

**New**

- **Create a site from a GitHub repository:** `fl create --from-github owner/repo`. The site then updates whenever you push. If Flowershow isn't allowed to read the repository yet, you get a link to allow it; then run the command again. Options: `--name`, `--branch` and `--root-dir`. For a private repository, add `--publish-private` to confirm that anyone may read the published files.
- **Connect your own domain:** `fl domain set example.com` shows the exact DNS records to add, `fl domain status` tells you whether it works yet, and `fl domain remove` takes it off again. Setting another domain replaces the current one. The site must be on Premium, and only its owner can set or remove a domain.
- **Get a payment link:** `fl upgrade` for Premium on one site, or `fl upgrade --plan unlimited` (or `ultra`) for all your sites. Add `--interval year` to pay yearly. The command never charges you: you see the price and confirm on Stripe's page.
- **For scripts and AI agents:** these commands take `--json`. Most errors come with a fixed code and, where a person has to do something, the link to open.

**Better messages**

- **`fl` says what it skipped**, such as `node_modules/` or `build/`, and links to how to publish it anyway.
- **`fl settings` shows a site that only invited people can open as private.** Before, it said `public`, although the site was private all along.
- **`fl` says who can really annotate** on a private site: people with the password, or people you invited as commenters or above. Before, it said "anyone with this link".
- **A folder with only Word, PDF, CSV or TSV files no longer gets a warning** that the site will be empty.

## 2.12.0

- Publishing to a site that syncs from GitHub is refused by the server, because the next push to the repository would overwrite it. `fl` prints the server's explanation (naming the repository) and how to go ahead: the new `--overwrite-github-sync` flag (on `fl` and `fl sync`) publishes anyway.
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
