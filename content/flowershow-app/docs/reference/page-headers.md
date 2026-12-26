---
title: Page headers
description: Configure page headers and SEO meta tags.
---

> [!tip] Blog posts
> Pages in a `blog/` or `posts/` folder use the post version of this header (a larger title, a byline with author photos, the `image` as a cover, and previous/next and "Read more" at the end). See [[post-pages|Post pages]].

## Available configuration options

Here are all the available page configuration options:

```yaml
---
title: My Page Title
description: A brief description
authors: ["John Doe", "Jane Smith"]
date: 2024-03-06
image: content/assets/my-image.jpg
---
```

### Title

The `title` field sets your page's title and is displayed in page header.

It's also used in:

- Page header
- Sidebar navigation
- Browser tab title
- Search engine result title
- Social media preview title

> [!note]
> Instead of using `title` frontmatter field, you can just set top level markdown `# Page title`. If neither `title` frontmatter field nor level 1 markdown heading is used, title will default to the filename.

### Description

The `description` field provides a brief summary of your page content and is displayed in page header.

It's also used in:

- Search engine result snippet
- Social media preview description

If a page has no `description`, Flowershow uses the opening sentence of the page as a short subtitle-style description (up to 140 characters) for search results and previews. It isn't shown in the page header, since the paragraph is right there.

### Authors

The `authors` field lets you specify one or more authors for the page. Authors are displayed in page header.

```yaml
authors: ["John Doe"]           # Single author
authors: ["John", "Jane"]       # Multiple authors
```

See [[page-authors|Page authors]] for details on creating dedicated author pages with avatars.

### Date

The `date` field sets the publication date for your page and is displayed in page header.

```yaml
date: 2024-03-06 # YYYY-MM-DD format
```

### Last updated

Show "Updated November 30, 2026" in the page header, so readers know how fresh a page is.

It is off by default. Turn it on for the whole site under **Settings → Content → Show Last Updated** in the dashboard, or in `config.json`:

```json
"showLastUpdated": true
```

Override the site-wide setting on a single page with `showLastUpdated: true` or `false` in frontmatter.

The date is, in this order:

1. The page's frontmatter `updated` (`lastUpdated`, `modified` and `lastmod` work too):

   ```yaml
   updated: 2026-11-30
   ```

2. Otherwise, the day Flowershow saw the page's content change, whether you publish from GitHub, the CLI, Obsidian or by drag and drop.

Flowershow never guesses:

- A page shows no date until it has changed since it was first published. Pages published before this feature show one after their next edit, or if you add `updated`.
- Publishing or syncing an unchanged file does not move the date.
- A computed date is hidden if it is not later than the page's `date`.
- Any change to the file counts, including a frontmatter-only edit. So does switching between GitHub and the CLI if the two use different line endings.
- A renamed or moved file is a new page, so it starts again without a date. So does a site replaced with `overwrite: true` through the REST API.
- Computed dates are days in UTC.

### Reading time

Show an estimated reading time (e.g. "8 min read") in the page header, next to the authors and date. It's calculated from the page's word count at 200 words per minute, rounded up.

Reading time is off by default. Turn it on for the whole site under **Settings → Content → Show Reading Time** in the dashboard, or in `config.json`:

```json
"showReadingTime": true
```

Override the site-wide setting on a single page with frontmatter:

```yaml
---
title: A long guide
showReadingTime: true # or false to hide it on this page
---
```

### Breadcrumbs

Show a breadcrumb trail above the page title, e.g. **Guides › Advanced › Tuning**. The trail follows your site's folder structure, the same one the [[sidebar|sidebar]] uses. Folders link to their `index.md` or `README.md` page, or to an Obsidian folder note beside them (`guides.md` next to `guides/`), if they have one. The last crumb is the current page.

Breadcrumbs are on by default. Turn them off for the whole site under **Settings → Content → Show Breadcrumbs** in the dashboard, or in `config.json`:

```json
"showBreadcrumbs": false
```

Breadcrumbs appear above the title on every screen size. Pages in the root folder have nothing above them, so they show no breadcrumbs.

Override the site-wide setting on a single page with frontmatter:

```yaml
---
title: Install
showBreadcrumbs: false # or true to show them when the site has them off
---
```

#### Group pages on a flat site with `section`

If your pages sit side by side in one folder, the folder tree can't express grouping. Set `section` in a page's frontmatter to replace the folder trail with your own label:

```yaml
---
title: Guide
section: Use it
---
```

This page's breadcrumbs read **Use it › Guide**. The section label isn't a link.

Style the trail with the `.page-header-breadcrumbs` class. See the [[theme-class-reference|theme class reference]] for the other breadcrumb classes.

### Featured image

The `image` field sets a featured image for your page.

It's also is used in:

- Social media preview cards[^1]

When someone shares your page on platforms like Twitter, LinkedIn, or Facebook, the featured image will be used to create a rich preview card, making your content stand out in social feeds.

For example:

![[cloud-featured-image.png]]

You can specify your featured image in two ways:

1. **Repository Path**: Use a relative or absolute path to an image in your repository
2. **External URL**: Link to an image hosted elsewhere on the web

#### Adding a featured image

Add the `image` field to your page's frontmatter:

```yaml
---
title: My Page
image: content/assets/my-image.jpg # relative path
---
```

Or use an absolute path from your repository root:

```yaml
---
title: My Page
image: /content/assets/my-image.jpg # absolute path
---
```

You can also use external URLs:

```yaml
---
title: My Page
image: https://example.com/my-image.jpg # external URL
---
```

> [!tip]
> Using images from your repository gives you more control and ensures they're always available. External URLs are convenient but depend on the external source staying available.

#### Best practices

- Use descriptive titles and descriptions for better SEO
- Include featured images when possible for better social sharing
- Recommended image dimensions: 1200x630 pixels (1.91:1 ratio) for optimal social media sharing
- Keep image file sizes reasonable (under 1MB) for better performance
- Use high-quality, relevant images with good contrast; avoid text in images as social platforms may add their own
- Respect image copyright: use your own images, properly licensed photos, or images from free stock photo sites
- Use ISO date format (YYYY-MM-DD) for dates

#### Testing featured images

After adding a featured image:

1. Wait for your site to sync
2. View your page to see the featured image
3. Test how it looks when shared using social media preview tools or by sharing the page on a test account

## If your frontmatter has a mistake

Flowershow still publishes the page, but without its frontmatter: the title falls back to the first heading or the file name, and the description, image and other fields are missing.

`fl` prints the error when you publish. In your site's dashboard, a warning next to **Published** links to **History**, where the error is shown under the file. The warning is about your latest publish only. If your site syncs from GitHub, it goes away with your next push even if the page isn't fixed yet; the error stays in **History** under the push that caused it.

The most common cause is a colon followed by a space inside a value. This doesn't work:

```yaml
---
description: Our position on AI: slow down
---
```

Put the value in quotes:

```yaml
---
description: "Our position on AI: slow down"
---
```

[^1]: Custom social share images are only available on premium sites.
