---
title: Page title
description: Set the title of your page, both for display and for SEO
---

## Methods

### Frontmatter title

```markdown
---
title: "Your Page Title"
---

content in your-page-title.md
```

**Resulting page title:** "Your Page Title"

### Level 1 heading

```markdown
# Your Page Title

content in your-page-title.md
```

**Resulting page title:** "Your Page Title"

### Filename (fallback)

```
(no title set)
content in your-page-title.md
```

**Resulting page title:** "your-page-title"

Your home page is the exception: a title that is only `README` or `index` says nothing to visitors, so your site's name is shown instead. Add a title or a `# Heading` to choose your own.

> [!hint]
> With the filename fallback, you can use descriptive filenames like `Complete Guide to Markdown Syntax.md` — the page title will be "Complete Guide to Markdown Syntax" and the URL path will be `/Complete+Guide+to+Markdown+Syntax`.

## Title precedence order

Flowershow uses the following precedence order for page titles (highest to lowest):

1. **Frontmatter `title` field** (highest precedence)
2. **First level 1 heading** (`# Heading`)
3. **Filename** (fallback; your site's name on a home page called `README` or `index`)

## Where the title shows

The page title shows at the top of the page: in the page header, or in the [[hero-sections|hero]] if the page has one. A `# Heading` that opens your text is usually the same title, so Flowershow hides it there.

```mermaid
flowchart TD
  A["Text opens with a # Heading"] --> B{"Does the page have a hero?"}
  B -- No --> C["Hidden: the page header shows the title"]
  B -- Yes --> D{"Same words as the hero title?"}
  D -- Yes --> E["Hidden: the hero shows it"]
  D -- No --> F["Shown under the hero"]
```

- Case, punctuation and formatting don't count when comparing the words.
- Without a hero, the opening heading is hidden even if it differs from the frontmatter `title`. To show it, make it a `## Heading`.
- A `# Heading` that comes after other text shows as usual.
- A page with `layout: plain` has no page header, so its opening heading shows.

## SEO

Page titles appear in search results, browser tabs, and social shares. Key considerations:

- Include relevant keywords
- Keep titles under 60 characters
- Make titles unique across your site
