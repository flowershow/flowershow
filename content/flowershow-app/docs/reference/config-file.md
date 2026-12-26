---
title: "`config.json` file"
description: Reference for all available options in the config.json site configuration file.
---

## What is `config.json`?

`config.json` is the file-based configuration for your Flowershow site. It lets you version-control your settings alongside your content.

> [!important]
> `config.json` values always win over dashboard settings.

Every option is optional, and a site works without this file. A typical starter, with a name and two navbar links:

```json
{
  "siteName": "My Site",
  "description": "What this site is about",
  "nav": {
    "links": [
      { "name": "Guide", "href": "/guide" },
      { "name": "About", "href": "/about" }
    ]
  }
}
```

## File location

Place `config.json` in the root of your published content folder. For most users that means the root of the repository. If you publish only a subfolder of your vault or repo, place the file inside that subfolder.

If your site syncs from GitHub and `config.json` isn't valid JSON (saved as UTF-8), or `contentInclude` or `contentExclude` isn't a list of paths, the sync stops and your publish history shows what to fix. That sync changes no files; fix the file and push again. `fl` 2.13.0 and later also stops when it can't use the file, says what is wrong and publishes nothing.

## Options

### `siteName`

**Type:** `string`  
**Default:** your project name

Your site's name — appended as a suffix to every page title (browser tabs, search results, social shares) and shown in the navbar and footer. Overrides the name set in the dashboard under **Settings → General → Name**. [[seo-social-metadata|Learn more →]]

```json
"siteName": "My Digital Garden"
```

> [!note]
> `title` is still accepted as a deprecated alias for `siteName`. Existing configs keep working, but new sites should use `siteName`.

---

### `description`

**Type:** `string`  
**Default:** —

Fallback description used in search results and social previews when a page has no `description` set in its frontmatter. Per-page descriptions override this entirely — they are not combined. [[seo-social-metadata|Learn more →]]

```json
"description": "Notes and essays on software and ideas"
```

---

### `image` (⭐️ Premium feature)

**Type:** `string`  
**Default:** —

Path (relative to your content root) or external URL for the default social share image (Open Graph / Twitter Card). [[seo-social-metadata|Learn more →]]

```json
"image": "/assets/social-card.jpg"
```

---

### `imagePosition`

**Type:** `string`  
**Default:** `"center"`

Which part of the site `image` a social preview card keeps when it crops the picture to its column. Reads like CSS `object-position`: keywords (`"left bottom"`, `"top"`) or percentages across and down (`"30% 70%"`). A page can set its own `imagePosition` in frontmatter. [[seo-social-metadata#Image position|Learn more →]]

```json
"imagePosition": "left bottom"
```

---

### `logo`

**Type:** `string`  
**Default:** —

Path to a logo image shown in the navbar. Relative to your content root. If you don't set one, the Flowershow logo is shown; use [`showLogo`](#showlogo) to hide it.

```json
"logo": "logo.png"
```

---

### `showLogo`

**Type:** `boolean`  
**Default:** `true`

Set to `false` to show no logo in the navbar, not even the default Flowershow logo. The navbar then shows your nav title or site name on its own.

```json
"showLogo": false
```

---

### `favicon` (⭐️ Premium feature)

**Type:** `string`  
**Default:** —

Path to a favicon image, or a single emoji character. [[custom-favicon|Learn more →]]

```json
"favicon": "/assets/favicon.png"
```

---

### `nav`

**Type:** `object`  
**Default:** —

Navbar configuration. [[navbar|Learn more →]]

| Field   | Type                             | Description                      |
| ------- | -------------------------------- | -------------------------------- |
| `title` | `string`                         | Site name shown next to the logo |
| `links` | `Array<NavLink \| NavDropdown>`  | Navigation links or dropdowns    |
| `cta`   | `{ name: string, href: string }` | Call-to-action button            |

Where `NavLink` is `{ name: string, href: string }` and `NavDropdown` is `{ name: string, links: NavLink[] }`.

```json
"nav": {
  "title": "My Site",
  "links": [
    { "name": "Blog", "href": "/blog" },
    {
      "name": "Docs",
      "links": [
        { "name": "Getting started", "href": "/docs/getting-started" },
        { "name": "Reference", "href": "/docs/reference" }
      ]
    }
  ],
  "cta": { "name": "Sign up", "href": "/signup" }
}
```

---

### `social`

**Type:** `Array<{ label: string, href: string }>`  
**Default:** —

Social media links shown in the navbar and footer. [[social-links|Learn more →]]

Supported `label` values: `bsky`, `bluesky`, `discord`, `mail`, `facebook`, `github`, `instagram`, `linkedin`, `mastodon`, `pinterest`, `reddit`, `spotify`, `substack`, `telegram`, `threads`, `tiktok`, `twitter`, `whatsapp`, `x`, `youtube`.

```json
"social": [
  { "label": "github", "href": "https://github.com/yourusername" },
  { "label": "twitter", "href": "https://twitter.com/yourusername" }
]
```

---

### `footer`

**Type:** `object`  
**Default:** —

Footer configuration. Premium sites can instead replace the whole footer with a `_footer.html` file. [[footer|Learn more →]]

The navbar works the same way: Premium sites can replace the navbar content with a `_navbar.html` file. [[navbar#custom-navbar|Learn more →]]

| Field        | Type                      | Description                     |
| ------------ | ------------------------- | ------------------------------- |
| `navigation` | `FooterNavigationGroup[]` | Link groups shown in the footer |

Where `FooterNavigationGroup` is `{ title: string, links: Array<{ name: string, href: string }> }`.

```json
"footer": {
  "navigation": [
    {
      "title": "Resources",
      "links": [
        { "name": "Docs", "href": "/docs" },
        { "name": "Blog", "href": "/blog" }
      ]
    }
  ]
}
```

---

### `banner`

**Type:** `object`  
**Default:** —

An announcement bar shown above the navbar on every page. [[banner|Learn more →]]

| Field         | Type      | Description                                                              |
| ------------- | --------- | ------------------------------------------------------------------------ |
| `text`        | `string`  | One line, up to 200 characters. Supports `**bold**`, `*italic*`, `[label](url)` |
| `dismissible` | `boolean` | Let visitors close the bar. Default `true`                               |

```json
"banner": {
  "text": "We just launched **v2**! [Read more](/blog/v2)",
  "dismissible": false
}
```

---

### `layout`

**Type:** `"docs" | "reading"`  
**Default:** `"docs"`

Choose the page layout for the whole site: `docs` (default) or `reading`. Can also be set per page in frontmatter. [[site-layouts|Learn more →]]

```json
"layout": "reading"
```

---

### `showSidebar`

**Type:** `boolean`  
**Default:** `true`

Show or hide the sidebar navigation. [[sidebar|Learn more →]]

```json
"showSidebar": false
```

---

### `sidebar`

**Type:** `object`  
**Default:** —

Fine-grained sidebar options. [[sidebar|Learn more →]]

| Field     | Type                | Description                                 |
| --------- | ------------------- | ------------------------------------------- |
| `orderBy` | `"title" \| "path"` | Sort order for sidebar items                |
| `paths`   | `string[]`          | Limit the sidebar to specific content paths |

```json
"sidebar": {
  "orderBy": "title",
  "paths": ["/docs"]
}
```

---

### `showToc`

**Type:** `boolean`  
**Default:** `true`

Show or hide the in-page table of contents. [[table-of-contents|Learn more →]]

```json
"showToc": false
```

---

### `toc.style`

**Type:** `"panel" | "rail"`  
**Default:** `"panel"`

Choose how the table of contents looks. `rail` shows a column of short ticks in the right-hand column that opens an outline on hover. Can also be set per page in frontmatter. [[table-of-contents|Learn more →]]

```json
"toc": { "style": "rail" }
```

---

### `showBacklinks`

**Type:** `boolean`  
**Default:** `true`

Show or hide the backlinks panel at the bottom of each page. [[backlinks|Learn more →]]

```json
"showBacklinks": false
```

---

### `showTags`

**Type:** `boolean`  
**Default:** `true`

Show or hide tags across your site — inline `#tag` pills, the frontmatter tag row, and the `/tags` pages. When `false`, inline `#tags` render as plain text and the tag pages 404. [[tags|Learn more →]]

```json
"showTags": false
```

---

### `contentInclude`

**Type:** `string[]`  
**Default:** —

List of paths to include in your published site. If omitted, all files are included by default. [[content-filtering|Learn more →]]

```json
"contentInclude": ["/blog", "README.md"]
```

---

### `contentExclude`

**Type:** `string[]`  
**Default:** —

List of paths to exclude from your published site entirely — not published, not accessible by URL. Exclude rules take precedence over include rules. [[content-filtering|Learn more →]]

```json
"contentExclude": ["/blog/_archive"]
```

---

### `contentHide`

**Type:** `string[]`  
**Default:** —

List of paths to hide from the sidebar and search, but still published and accessible by URL. [[content-filtering|Learn more →]]

```json
"contentHide": ["/people"]
```

---

### `syntaxMode`

**Type:** `"auto" | "md" | "mdx"`  
**Default:** `"auto"`

Controls whether content is parsed as Markdown or MDX. [[syntax-mode|Learn more →]]

```json
"syntaxMode": "md"
```

---

### `analytics`

**Type:** `string`  
**Default:** —

Google Analytics 4 measurement ID. [[analytics|Learn more →]]

```json
"analytics": "G-XXXXXXXXXX"
```

---

### `umami`

**Type:** `{ websiteId: string, src?: string }`  
**Default:** —

Umami analytics configuration. [[analytics|Learn more →]]

| Field       | Type     | Description                                               |
| ----------- | -------- | --------------------------------------------------------- |
| `websiteId` | `string` | Your Umami website ID                                     |
| `src`       | `string` | URL of your Umami script (required for self-hosted Umami) |

```json
"umami": {
  "websiteId": "your-website-id",
  "src": "https://your-umami.example.com/script.js"
}
```

---

### `head` (⭐️ Premium feature)

**Type:** `string`  
**Default:** —

Raw HTML injected into the `<head>` of every page — third-party scripts, widget loaders, site-verification `<meta>` tags, or custom fonts. [[custom-head|Learn more →]]

```json
"head": "<script defer src=\"https://tally.so/widgets/embed.js\"></script>"
```

---

### `showComments`

**Type:** `boolean`  
**Default:** `false`

Enable or disable the comments section on pages. To fully set up comments, you must also configure `repoId` and `categoryId` in the [`giscus`](#giscus) object — comments won't work without them. [[comments|Learn more →]]

```json
"showComments": true
```

---

### `annotations`

**Type:** `boolean`  
**Default:** `false`

Let anyone who can view a Markdown page select text and leave a note, with no account. On a [[private-sites|private site]], which only invited people can open, only commenters and above can, signed in to their account. When it's off, annotations are off on every page; when it's on, a page can opt out with `annotations: false` in frontmatter. Pages with annotations on aren't indexed by search engines. [[annotations|Learn more →]]

```json
"annotations": true
```

---

### `giscus`

**Type:** `object`  
**Default:** —

Advanced Giscus options. Required when your site has no GitHub integration (e.g. publishing from Obsidian or CLI) — without it, Giscus has no repository to point to. [[comments|Learn more →]]

| Field              | Type                | Description                                          |
| ------------------ | ------------------- | ---------------------------------------------------- |
| `repo`             | `string`            | GitHub repo in `owner/repo` format                   |
| `repoId`           | `string`            | GitHub repo ID (**required**)                        |
| `category`         | `string`            | Discussion category name                             |
| `categoryId`       | `string`            | Discussion category ID (**required**)                |
| `theme`            | `string`            | Giscus theme name                                    |
| `lang`             | `string`            | Language code (e.g. `"en"`)                          |
| `mapping`          | `string`            | How discussions are mapped to pages (e.g. `"title"`) |
| `strict`           | `"0" \| "1"`        | Strict title matching                                |
| `reactionsEnabled` | `"0" \| "1"`        | Enable emoji reactions                               |
| `inputPosition`    | `"top" \| "bottom"` | Comment box position                                 |

```json
"giscus": {
  "repo": "username/repo",
  "repoId": "R_xxx",
  "category": "Discussions",
  "categoryId": "DIC_xxx"
}
```

---

### `showEditLink`

**Type:** `boolean`  
**Default:** `false`

Show an "Edit this page" link at the bottom of each page. [[edit-this-page|Learn more →]]

```json
"showEditLink": true
```

---

### `locale`

**Type:** `string` (a BCP 47 language tag such as `de-DE` or `fr`)  
**Default:** `"en-US"`

The language dates are written in on [[listings|listing pages and list blocks]]. Pages can override it with `locale` in frontmatter. An unknown tag falls back to `en-US`.

```json
"locale": "de-DE"
```

---

### `showReadingTime`

**Type:** `boolean`  
**Default:** `false`

Show an estimated reading time (e.g. "8 min read") in the page header. Pages can override it with `showReadingTime` in frontmatter. [[page-headers#reading-time|Learn more →]]

```json
"showReadingTime": true
```

---

### `showLastUpdated`

**Type:** `boolean`  
**Default:** `false`

Show "Updated November 30, 2026" in the page header. Pages can override it with `showLastUpdated` in frontmatter, and state the date with `updated`. [[page-headers#last-updated|Learn more →]]

```json
"showLastUpdated": true
```

---

### `showNavbar`

**Type:** `boolean`  
**Default:** `true`

Set to `false` to hide the site navbar on every page. Pages can override it with `showNavbar` in frontmatter. [[navbar#hide-the-navbar-on-a-page|Learn more →]]

```json
"showNavbar": false
```

---

### `showFooter`

**Type:** `boolean`  
**Default:** `true`

Set to `false` to hide the site footer on every page. Pages can override it with `showFooter` in frontmatter. [[footer#hide-the-footer-on-a-page|Learn more →]]

```json
"showFooter": false
```

---

### `showBreadcrumbs`

**Type:** `boolean`  
**Default:** `true`

Show a breadcrumb trail above the page title. Pages can override it with `showBreadcrumbs` in frontmatter, and set `section` to group pages on flat sites. [[page-headers#breadcrumbs|Learn more →]]

```json
"showBreadcrumbs": false
```

---

### `enableSearch` (⭐️ Premium feature)

**Type:** `boolean`  
**Default:** `false`

Enable site-wide full-text search.

```json
"enableSearch": true
```

---

### `enableRss`

**Type:** `boolean`  
**Default:** `false`

Enable an RSS feed for your site. [[rss-feed|Learn more →]]

```json
"enableRss": true
```

---

### `showBuiltWithButton` (⭐️ Premium feature)

**Type:** `boolean`  
**Default:** `false` on Premium sites (the button is hidden). Free sites always show it.

Show the "Built with Flowershow" button in the footer of a Premium site.

```json
"showBuiltWithButton": true
```

---

### `showRawLink`

**Type:** `boolean`  
**Default:** `false`

Show a link to the raw Markdown source of each page.

```json
"showRawLink": true
```

---

### `showPageActions`

**Type:** `boolean`  
**Default:** `false`

Show a menu beside the title of each page to copy the page as Markdown, view its Markdown source, or open it in ChatGPT or Claude. [[page-actions|Learn more →]]

```json
"showPageActions": true
```

---

### `enableLlmsTxt`

**Type:** `boolean`  
**Default:** `false`

Serve an auto-generated `/llms.txt` listing your pages with links to their Markdown, for AI assistants. A published `llms.txt` file is used instead. Not available on password-protected sites. [[llms-txt|Learn more →]]

```json
"enableLlmsTxt": true
```

---

### `redirects`

**Type:** `Array<{ from: string, to: string, permanent?: boolean }>`  
**Default:** —

URL redirects for moved or renamed pages. A `from` ending in `/*` redirects a whole folder, with `:splat` in `to` standing for the rest of the path. The first matching rule wins, and a redirect never applies where a page is published. [[redirects|Learn more →]]

| Field       | Type      | Description                                                                  |
| ----------- | --------- | ---------------------------------------------------------------------------- |
| `from`      | `string`  | The old URL path, or a folder ending in `/*`                                  |
| `to`        | `string`  | The new URL path or a full URL; `:splat` is replaced by the rest of the path |
| `permanent` | `boolean` | `true` for a 308 permanent redirect; defaults to a 307 temporary redirect    |

```json
"redirects": [
  { "from": "/blog/old-post", "to": "/blog/new-post" },
  { "from": "/old-section/*", "to": "/new-section/:splat" }
]
```

---

### `theme`

**Type:** `string | object`  
**Default:** —

Set the site theme. Pass a theme name as a string, or an object for additional options. [[themes|Themes]] · [[dark-mode|Dark mode]]

| Field            | Type                            | Description                 |
| ---------------- | ------------------------------- | --------------------------- |
| `theme`          | `string`                        | Theme name                  |
| `defaultMode`    | `"light" \| "dark" \| "system"` | Default color mode          |
| `showModeSwitch` | `boolean`                       | Show light/dark mode toggle |

```json
"theme": "superstack"
```

```json
"theme": {
  "theme": "superstack",
  "defaultMode": "dark",
  "showModeSwitch": true
}
```

---

### `showHero`

**Type:** `boolean`  
**Default:** —

Enable hero sections site-wide. When set, the root-level `title`, `description`, `image`, and `cta` fields provide default hero content for all pages. Individual pages can override these with frontmatter. [[hero-sections|Learn more →]]

```json
"showHero": true
```

---

### `cta`

**Type:** `Array<{ href: string, label: string }>`  
**Default:** —

Site-wide default call-to-action buttons used in hero sections. [[hero-sections|Learn more →]]

```json
"cta": [
  { "label": "Get started", "href": "/docs" },
  { "label": "View on GitHub", "href": "https://github.com/yourusername/yourrepo" }
]
```
