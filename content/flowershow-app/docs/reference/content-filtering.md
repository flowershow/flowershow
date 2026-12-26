---
title: Content filtering
description: Control which files and directories get published
---

Configure content filtering from the **Flowershow dashboard** under **Site Settings → Content**, or using `config.json` if you prefer to version-control your settings or manage them via an automated workflow.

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
- Build output: `dist`, `build`, `coverage`
- `.git`, `.gitignore`, `.flowershow`, `.DS_Store`, `Thumbs.db`

This applies in every folder. The **History** page of your site and the output of `fl` say what was skipped. If one of these files is already on your site, the next sync removes it from the site, not from your repository.

### Publish a skipped file

Name the file or folder in `contentInclude` in `config.json`. For a folder of pages called `build`:

```json
{ "contentInclude": ["/", "/build"] }
```

- `/` means everything else. Without it, only `build` is published.
- If you already have a `contentInclude` list, add only `"/build"`.
- Use the full path from the top of your site, such as `/docs/build`.

Think twice before you publish a `.env` file: it often holds passwords and keys, and anyone can read what is on a public site.

`fl` also leaves out what your `.gitignore` lists, even if `contentInclude` names it. `fl` 2.12.0 and older don't read `contentInclude` for these files, so [update it](/docs/reference/cli).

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
