---
title: Content filtering
description: Control which files and directories get published
---

Configure content filtering from the **Flowershow dashboard** under **Site Settings → Content**, or using `config.json` if you prefer to version-control your settings or manage them via an automated workflow.

## When changes apply

The rules in the dashboard apply each time your site is published: on a GitHub sync, with `fl`, from the Obsidian plugin, from a chat or from the dashboard. The rules in `config.json` are applied by GitHub sync and `fl`. Changing a rule doesn't change the site by itself. On the next GitHub sync or full publish of your folder, files that are already on the site but no longer allowed are removed from it. For a site that syncs from GitHub, that is your next push.

Your own files are never touched: to bring a page back, change the rule and publish again.

If `config.json` sets `contentInclude` or `contentExclude`, it replaces the dashboard's setting of the same name. When you publish a changed `config.json` directly (not through GitHub), its new rules take full effect from the publish after that; until then, new files that the dashboard's rules leave out are held back. If the dashboard's rules would leave out every file, nothing is published and you get a message instead.

Rules are paths to files or folders. Wildcards such as `*.md` are not supported.

## Include paths

Go to **Settings → Content → Content Include** and enter an array of paths to include in your published site:

```json
[
  "/blog",
  "README.md"
]
```

Leave this field empty to include all files by default. If set, only the listed paths are published — no other files or directories will be included.

`config.json` and `custom.css` are always published. A [[footer#custom-footer|custom footer]] (`_footer.html`) or [[navbar#custom-navbar|custom navbar]] (`_navbar.html`) is not: if you use Content Include, add them to the list.

## Exclude paths

Go to **Settings → Content → Content Exclude** and enter an array of paths to exclude from your published site:

```json
[
  "/drafts",
  "private.md"
]
```

Exclude rules take precedence over include rules, so you can use both fields together — for example, to publish only `/blog` while excluding a subdirectory within it:

**Content Include:**
```json
["/blog", "README.md"]
```

**Content Exclude:**
```json
["/blog/_archive"]
```

This publishes everything in `/blog` and `README.md`, but skips `/blog/_archive`.

## Hide paths

Go to **Settings → Content → Content Hide** and enter an array of paths to keep published but hidden from the [[sidebar|sidebar]] and search results:

```json
[
  "/docs/people",
  "/docs/internal"
]
```

Hidden pages are still synced, published, and accessible by URL — they just won't appear in the sidebar or search. This is useful for content like author profiles or reference pages that shouldn't clutter navigation.

### `contentExclude` vs `contentHide`

| | `contentExclude` | `contentHide` |
|---|---|---|
| **Published** | No | Yes |
| **Accessible by URL** | No | Yes |
| **In sidebar** | No | No |
| **In search** | No | No |
| **Can be linked to** | No | Yes |

## Skipped files

GitHub sync and `fl` leave out files that are rarely meant for a site:

- `.env`, `.env.*`, `*.log`
- `node_modules`, `.cache`, `.next`, `.vercel`, `.turbo`, `.nyc_output`
- Files of AI coding tools, which can hold private notes, chat logs and keys: `.claude`, `.agents`, `.cursor`, `.codex`, `.gemini`, `.windsurf`, `.mcp.json`, `.aider*` and similar. `CLAUDE.md`, `AGENTS.md` and a plain `skills` folder are published
- `.git`, `.gitignore`, `.flowershow`, `.DS_Store`, `Thumbs.db`

`fl` also leaves out `dist`, `build` and `coverage`, which are usually build output. GitHub sync publishes them: they were committed on purpose, and can be real pages.

Uploading files in the dashboard doesn't skip any of these, so leave them out yourself.

This applies in every folder. The **History** page of your site and the output of `fl` say what was skipped, except for system files such as `.DS_Store` and `.gitignore`. If one of these files is already on your site, the next sync removes it from the site, not from your repository. If your site's only pages are in the folders of AI coding tools, GitHub sync and `fl` stop and change nothing: name the folder in `contentInclude` to publish it, or in `contentExclude` to remove it.

### Publish a skipped file

Name the file or folder in `contentInclude` in `config.json`. If you don't have that file, create it at the top of your site's folder, then push (or run `fl` again). Use the file, not the dashboard: Content Include in the dashboard brings these back only for GitHub sync, not for `fl`.

For example, to publish a script your pages load from `node_modules`:

```json
{ "contentInclude": ["/", "/node_modules/mermaid"] }
```

- `/` means everything else. Without it, only that folder is published.
- If you already have a `contentInclude` list, add only `"/node_modules/mermaid"`.
- If you use Content Include in the dashboard, copy that list into `config.json` instead of `/`. The file replaces the dashboard's list, so `/` would publish everything the list keeps off your site.
- Use the full path from the top of your site, such as `/docs/node_modules/mermaid`.
- Skipped files inside a folder you name stay out, unless you name them too: `/.claude/skills` doesn't publish `/.claude/skills/.env`.

Think twice before you publish a `.env` file: it often holds passwords and keys, and anyone can read what is on a public site.

`fl` also follows your `.gitignore`: it leaves out what is listed there, even if `contentInclude` names it, and a line such as `!build/` brings a folder back, but not skipped files inside it. GitHub sync only looks at `contentInclude`. `fl` 2.12.0 and older don't read `contentInclude` for these files, so [update it](/docs/reference/cli).

## Page-level control

Exclude a specific page using `publish: false` in its frontmatter:

```md
---
title: "Draft Post"
publish: false
---
```

> [!note]
> `publish: false` takes precedence over site-wide settings. `publish: true` cannot override site-wide exclusion rules and has no practical effect — you cannot use it to publish only files marked with it.

## Rules

- Exclude rules take precedence over include rules
- Paths are relative to the content root directory
- Directory paths include all subdirectories
- Glob patterns are not supported

## Using config.json

If you want to version-control your configuration, or have your editor's AI agent manage settings without touching the dashboard, you can define everything in `config.json` instead. Values set in `config.json` take precedence over dashboard settings.

```json
{
  "contentInclude": [
    "/blog",
    "README.md"
  ],
  "contentExclude": [
    "/blog/_archive",
    "private.md"
  ],
  "contentHide": [
    "/docs/people",
    "/docs/internal"
  ]
}
```

- `contentInclude`: Array of paths to include. If omitted, all files are included by default.
- `contentExclude`: Array of paths to exclude entirely. Exclude rules take precedence over include rules.
- `contentHide`: Array of paths to keep published but hidden from sidebar and search.
