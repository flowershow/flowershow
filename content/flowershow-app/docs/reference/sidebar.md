---
title: Sidebar Configuration
description: Enable sidebar navigation that displays your site's structure.
---

Configure the sidebar from the **Flowershow dashboard** under **Site Settings → Content**, or using `config.json` if you prefer to version-control your settings or manage them via an automated workflow.

> [!note]
> The sidebar is enabled by default and automatically generates navigation based on your content directory structure.

Under the `reading` layout the sidebar moves behind a menu button at the top left of the page and opens as a drawer. See [[site-layouts|Site layouts]].

## Showing and hiding the sidebar

Go to **Settings → Content → Show Sidebar** and set it to `true` or `false`.

You can also hide the sidebar on a specific page (e.g. a landing page) by adding `showSidebar: false` to that page's frontmatter:

```md
---
showSidebar: false
---
```

This overrides both the site-wide **Show Sidebar** setting and **Sidebar Paths**.

## Sorting sidebar items

Go to **Settings → Content → Sidebar Order** and choose how items are sorted:

- **Path** — sort items alphabetically by their file path/name
- **Title** — sort items alphabetically by their document title

## Folder pages

A folder links to its own page when it has one: a `README.md` or `index.md` inside it, or an Obsidian folder note beside it (`projects.md` next to `projects/`; `projects.md` next to `Projects/` works too). Click the folder name to open the page, or the arrow to expand the folder. The folder's page is not listed again among its children. The folder is labelled with that page's title (its frontmatter `title`, or its first heading), so a folder `0-intro/` whose README has `title: Intro and motivation` shows as "Intro and motivation". A folder with no page, or whose page has no title, shows its folder name.

## Showing the sidebar only on specific routes

Go to **Settings → Content → Sidebar Paths** and enter a JSON array of path prefixes. When set, the sidebar only appears on pages whose path starts with one of the listed prefixes, and only displays content within those paths.

```json
["/docs", "/guides"]
```

With this configuration, the sidebar shows on `/docs`, `/docs/getting-started`, `/guides/intro`, etc., but not on `/`, `/blog`, or other pages.

If **Sidebar Paths** is not set, the sidebar shows on all pages (default behavior).

## Hiding paths from the sidebar

To hide specific subfolders from the sidebar tree, use the **Content Hide** setting under **Settings → Content**. Hidden pages are still accessible by URL — they just won't appear in the sidebar navigation or search results.

See [[content-filtering|Content Filtering]] for details.

## Mobile sidebar

On mobile, the sidebar is replaced by a slide-out drawer, opened from the bar at the top of the page. Your current location in the site tree is shown as [[page-headers#breadcrumbs|breadcrumbs]] above the page title.

## Using config.json

If you want to version-control your configuration, or have your editor's AI agent manage settings without touching the dashboard, you can define everything in `config.json` instead. Values set in `config.json` take precedence over dashboard settings.

```json
{
  "showSidebar": true,
  "sidebar": {
    "orderBy": "title",
    "paths": ["/docs", "/guides"]
  }
}
```

- `showSidebar`: Set to `false` to hide the sidebar site-wide
- `sidebar.orderBy`: Sort order for sidebar items — `"title"` (alphabetical by document title) or `"path"` (alphabetical by file path)
- `sidebar.paths`: Array of path prefixes — when set, the sidebar only appears on pages matching one of the listed prefixes

To disable the sidebar on a single page, add `showSidebar: false` to that page's frontmatter — this works regardless of how you configure the site-wide setting.
