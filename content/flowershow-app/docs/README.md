---
title: Flowershow Docs
description: Turn a folder of Markdown or HTML into a website. Quick start, guides and reference for people and AI agents.
---

Flowershow turns a folder of Markdown or HTML into a website: docs, blogs, knowledge bases, landing pages. There is no build step and no project to set up. Publish from the terminal, GitHub, Obsidian or your AI.

## Quick start

### With an AI agent (recommended)

Paste this to Claude Code, Codex, Cursor or any agent with a terminal:

```text
Set up Flowershow here, following
https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md
```

That file is the Flowershow skill: the complete steps to install, publish, configure and connect a domain. [Install it](/docs/agents/skills) to have your agent use it every time.

### By hand

```bash
# Install fl without sudo (macOS / Linux)
export FL_INSTALL_DIR="$HOME/.local/bin" PATH="$HOME/.local/bin:$PATH"
curl -fsSL https://flowershow.app/install.sh | sh

# Publish without an account (7 days, with a claim link)
fl --anon --yes ./my-folder

# Or publish to your account
fl login
fl --yes ./my-folder
```

`fl` is a single binary. There is no npm package: `@flowershow/publish` and `flowershow` on npm are the old CLI and are deprecated.

A folder needs only a `README.md` (or `index.md`) as its home page. Pages, folders and the sidebar follow your files, so a docs site needs no config. Run the same command again to update the site.

Starting from an empty folder? Write a `README.md`, publish it with `fl --anon --yes .`, and you have a live link to share plus a claim link to keep the site.

Every page here is also available as Markdown: add `.md` to its URL (for a section page such as `/docs/agents`, add `/README.md`), or start from the [docs index](/docs/sitemap.md).

## Other ways to publish

<div class="not-prose my-6 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/getting-started">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Getting Started</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">From Obsidian, GitHub, the browser or your AI.</div>
  </a>
</div>

## Site setup

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/home-page">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Home page</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">How Flowershow picks which file to show at /.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/content-filtering">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Content filtering</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Include/exclude files and directories.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/redirects">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Redirects</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">URL redirects for moved or renamed pages.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/rss-feed">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">RSS feed</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Subscribe feed for pages with a <code>date</code> field.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/custom-domain">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Custom domain</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Use your own domain (Premium), step by step.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/password-protection">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Password protection</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Restrict access with a password (Premium).</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/custom-favicon">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Favicon</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Custom favicon image or emoji (Premium).</div>
  </a>
</div>

## Layout & navigation

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/navbar">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Navbar</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Logo, title, nav links and social links.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/footer">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Footer</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Footer navigation columns and links.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/sidebar">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Sidebar</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Show site structure in a left sidebar.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/table-of-contents">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Table of contents</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Per-page table of contents.</div>
  </a>
</div>

## Pages & content

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/page-title">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Page titles</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Control how page titles display and appear in search.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/page-headers">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Page headers</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Configure headers and meta tags.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/page-authors">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Page authors</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Author profiles with avatars and links.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/hero-sections">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Hero sections</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Full-width banners with images and CTAs.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/listings">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Listing pages</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Blog indexes and project grids from any folder.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/seo-social-metadata">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">SEO &amp; social metadata</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Open Graph images, descriptions, titles.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/edit-this-page">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">"Edit this page" links</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Link to source file on GitHub.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/comments">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Comments</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Page comments via Giscus / GitHub Discussions.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/forms">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Forms</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Newsletter signups, contact forms, surveys.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/guides/publish-blog">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Blog setup</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Add a blog section with listings and authors.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/backlinks">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Backlinks</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Show which pages link to the current page.</div>
  </a>
</div>

## Appearance

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/themes">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Themes</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Switch between official themes.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/custom-styles">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Custom styles</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Override default styles with CSS.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/dark-mode">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Dark mode</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Light/dark theme and mode switcher.</div>
  </a>
</div>

## Writing & syntax

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/frontmatter-variables">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Frontmatter variables</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">All supported frontmatter fields.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/syntax">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Supported syntax</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Markdown, GFM, and Obsidian syntax.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/supported-file-types">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Supported file types</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Markdown, HTML, Canvas, data and images: what renders and what's served as-is.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/syntax-mode">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Syntax mode</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Markdown vs MDX rendering.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/math">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Math equations</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">LaTeX math via KaTeX.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/mermaid">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Mermaid diagrams</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Text-based diagrams and charts.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/obsidian-canvas">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Canvas</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Obsidian Canvas support.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/obsidian-bases">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Obsidian Bases</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Database views from Obsidian.</div>
  </a>
</div>

## Agents

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/markdown-access">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Markdown access</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Fetch any page as raw markdown by appending .md to the URL.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/skills">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Skills</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Install the Flowershow skill so your AI assistant can publish and manage sites.</div>
  </a>
</div>

## Troubleshooting

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/guides/debug-mdx-errors">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Debugging MDX errors</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Common errors and fixes.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/guides/debug-404s">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Debugging 404 pages</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">URL-to-file mapping and common fixes.</div>
  </a>
</div>

## Reference

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/cli">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">CLI</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">All CLI commands and options.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/reference/config-file">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">config.json</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">All config file options and types.</div>
  </a>
</div>
