#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GROUPS = [
  {
    id: 'layout',
    title: 'Site layout and page shell',
    description: 'Top-level site grid, responsive rails, and shell variants.',
    dom: `.site-layout[.no-nav]\n├─ .site-navbar (optional)\n├─ .site-body (structural wrapper)\n│  ├─ .site-subnav (optional)\n│  ├─ .page-hero-container (optional)\n│  └─ .layout-inner[.has-sidebar | .has-toc | .has-sidebar-and-toc][.is-toc-rail] | .layout-inner.layout-reading[.has-right-panel]\n│     ├─ .layout-inner-left\n│     ├─ .layout-inner-center (structural wrapper)\n│     │  └─ main.page-main (structural wrapper)\n│     └─ .layout-inner-right\n└─ .site-footer`,
  },
  {
    id: 'navigation',
    title: 'Navbar and mobile navigation',
    description:
      'Desktop navbar, dropdowns, mobile navigation, theme switch, and visitor controls.',
    dom: `.site-navbar\n├─ .site-navbar-inner\n│  ├─ .site-navbar-site-name\n│  ├─ .site-navbar-links-container\n│  │  ├─ .site-navbar-link\n│  │  └─ .site-navbar-dropdown\n│  └─ .site-navbar-mobile-nav-button\n└─ .mobile-nav\n.site-navbar.site-navbar--custom (_navbar.html)\n└─ .site-navbar-inner\n   ├─ .site-navbar-custom\n   ├─ .site-navbar-search-container (optional)\n   └─ .site-navbar-theme-switch-container (optional)`,
  },
  {
    id: 'sidebar',
    title: 'Subnavigation, sidebar, and site tree',
    description:
      "Breadcrumbs, desktop site tree, the small-screen sidebar drawer, and the reading layout's site contents menu button.",
    dom: `.site-subnav\n├─ .site-subnav-breadcrumbs\n└─ .site-subnav-menu-button\n.layout-inner-left\n└─ .site-sidebar\n   └─ .site-tree\n.layout-reading .layout-inner-left\n└─ .reading-rail\n   ├─ button.site-contents-menu-button > .site-contents-menu-icon\n   └─ .page-toc-container.is-rail.is-left > nav.toc-rail[data-side="left"]\nbody (dialog portal)\n└─ .sidebar-drawer[.is-page-menu]\n   └─ .sidebar-drawer-panel\n      └─ .site-tree`,
  },
  {
    id: 'content',
    title: 'Page header, hero, and rendered content',
    description:
      'Page identity, hero content, Markdown body, code controls, images, and task-list hooks.',
    dom: `.page-hero-container\n└─ .page-hero[.has-image | .image-full[.overlay-dark | .overlay-light]]\nmain.page-main (structural wrapper)\n├─ .page-header\n│  ├─ .page-header-title (or .page-header-title-row > h1.page-header-title, .page-header-actions)\n│  │  └─ .page-actions > button.page-actions-copy, button.page-actions-toggle, .page-actions-menu > .page-actions-item (showPageActions)\n│  ├─ .page-header-description\n│  └─ .page-header-metadata-container\n└─ .page-body (structural wrapper)\n   └─ .rendered-mdx[.is-plain]`,
  },
  {
    id: 'post',
    title: 'Post pages',
    description:
      'Individual posts: dated pages in a `blog/` or `posts/` folder, pages of a folder listed by its own `layout: list` page that is a dated feed, or pages with `layout: post`. The header keeps the `.page-header-*` classes; tags move to the article footer. Custom properties: `--post-max-width`, `--post-wide-max-width`, `--post-body-size`, `--post-hero-max-height`, `--post-hero-radius`, `--post-avatar-size`, `--post-meta-color`, `--post-eyebrow-color`, `--post-rule-color`.',
    dom: `.layout-inner-center.post-layout\n└─ main.page-main\n   ├─ article.post-page[data-layout="post"]\n   │  ├─ header.page-header.post-header\n   │  │  ├─ nav.page-header-breadcrumbs.post-eyebrow (folders above the post)\n   │  │  ├─ h1.page-header-title\n   │  │  ├─ p.page-header-description.post-dek\n   │  │  ├─ .page-header-metadata-container.post-byline[data-avatars]\n   │  │  │  ├─ .page-header-authors-container.post-byline-authors\n   │  │  │  │  ├─ .page-header-authors-avatars-container.post-byline-avatars > img.page-header-author-avatar.post-byline-avatar\n   │  │  │  │  └─ .page-header-authors-names-container.post-byline-names > .page-header-author-name\n   │  │  │  └─ .post-byline-meta > .page-header-date > time, .page-header-updated > time, .page-header-reading-time\n   │  │  └─ figure.post-hero > img.post-hero-img, figcaption.post-hero-caption\n   │  ├─ .page-body > .rendered-mdx#mdxpage\n   │  └─ footer.post-footer > .page-header-tags.post-tags > .tag-pill\n   ├─ nav.post-nav > a.post-nav-link.post-nav-link--prev | --next > .post-nav-label, .post-nav-title (or .post-nav-placeholder)\n   └─ section.post-read-more > h2.post-read-more-title, section.list-component.list-component--grid (the listing grid cards)`,
  },
  {
    id: 'toc',
    title: 'Table of contents',
    description:
      'The page ToC panel or tick rail, its nested items, and the inline Contents block.',
    dom: `.page-toc-container\n└─ .toc\n   ├─ .toc-title\n   └─ .toc-item\n      ├─ .toc-item-self\n      └─ .toc-item-children\n.page-toc-container.is-rail (toc.style: rail)\n└─ nav.toc-rail[data-open][data-side="left" | "right"]\n   ├─ button.toc-rail-button > .toc-rail-ticks > .toc-rail-tick[data-depth][data-current][data-read]\n   └─ .toc-rail-outline > ol > li[data-depth][data-current] > a\ndetails.toc-inline[data-toc-style] (narrow screens, before .rendered-mdx#mdxpage)\n├─ summary\n└─ ol > li[data-depth] > a`,
  },
  {
    id: 'listings',
    title: 'Lists, cards, skeletons, and pagination',
    description:
      'Collection/blog listing cards, empty and error states, loading placeholders, and pagination controls.',
    dom: `.layout-inner-center.listing-layout[data-view] (page-level listings: the page column)\n└─ main.page-main > div.listing-page[data-view] (layout: list, zero-config blog/posts)\n├─ header.page-header > .page-header-title-row > h1.page-header-title, .page-header-actions > a.listing-page-feed-link > svg.listing-page-feed-icon, span.listing-page-feed-label (feed link when the site has RSS on)\n└─ .page-body > .rendered-mdx#mdxpage > .listing-page-intro (the page's own text), .listing-page-listing (the rule, then the listing)\nsection.list-component[.list-component--list | --grid | --compact | --people | --magazine][data-view][data-media][data-media-side][data-ratio][data-listing-notes]   (div without data-view for legacy <List />)\n├─ .list-component-magazine-top[data-layout=solo|pair|trio|lead-more|full] (magazine, page 1)\n│  ├─ article.list-component-item.list-component-item--featured (the hero)\n│  ├─ .list-component-magazine-side > article.list-component-item.list-component-item--card\n│  └─ .list-component-magazine-more > h2.list-component-section-heading, article.list-component-item.list-component-item--brief\n├─ .list-component-magazine-rest (magazine: the remaining rows, after h2.list-component-section-heading)\n├─ h2.list-component-group-heading (optional, with group)\n├─ article.list-component-item[.list-component-item--featured] / .list-component-skeleton-item (legacy only)\n│  ├─ .list-component-item-media > a.list-component-item-media-link > img.list-component-item-media-img (item image or defaultImage)\n│  │  | .list-component-item-media.list-component-item-media--placeholder[aria-hidden] (empty accent-tinted tile: grid card, or list/magazine row when at least half the items have an image; off with defaultImage: none)\n│  │  | .list-component-item-media.list-component-item-media--placeholder[aria-hidden] > span.list-component-item-initials (people view, no photo)\n│  └─ .list-component-item-content\n│     ├─ .list-component-item-eyebrow > span\n│     ├─ .list-component-item-headline > a.list-component-item-headline-link\n│     ├─ .list-component-item-summary\n│     ├─ .list-component-item-meta\n│     │  ├─ time.list-component-item-date\n│     │  ├─ .list-component-item-authors > .list-component-item-avatars > img.list-component-item-author-avatar, .list-component-item-author, .list-component-item-authors-more\n│     │  └─ .list-component-item-meta-value[data-field]\n│     └─ .list-component-item-footnote (legacy only)\n└─ nav.list-component-pagination\n   ├─ .list-component-pagination-nav > .list-component-pagination-button[.is-disabled]\n   └─ .list-component-pagination-pages\n.list-component-empty (no matching pages)\n.list-component-error[.list-component-error--block] (items failed to load / invalid block)`,
  },
  {
    id: 'tags',
    title: 'Tag index and per-tag pages',
    description:
      'Generated navigation pages for the `/tags` index and each `/tags/{tag}` listing, plus the inline tag pill emitted in rendered content.',
    dom: `.tags-page (structural wrapper)\n├─ .tags-page-header\n│  └─ .tags-page-title\n├─ .tags-page-empty (empty state)\n├─ ul.tag-index (/tags index)\n│  └─ .tag-index-item\n│     ├─ .tag-pill\n│     └─ .tag-index-count\n└─ ol.tag-page-list (/tags/{tag})\n   └─ .tag-page-list-item\n      └─ .tag-page-list-description`,
  },
  {
    id: 'changelog',
    title: 'Changelog',
    description:
      'Built-in changelog timeline for changelog/ folders (or folders with layout: changelog), single CHANGELOG.md files (or pages with layout: changelog), and the single-entry page.',
    dom: `.changelog\n├─ .changelog-header\n│  ├─ .changelog-title\n│  └─ .changelog-intro\n├─ ol.changelog-entries\n│  └─ li.changelog-entry[.is-unreleased]\n│     ├─ .changelog-entry-meta\n│     │  └─ .changelog-entry-meta-inner\n│     │     ├─ .changelog-entry-date\n│     │     ├─ .changelog-entry-compare (CHANGELOG.md)\n│     │     ├─ .changelog-entry-version\n│     │     └─ .changelog-entry-authors\n│     │        └─ .changelog-entry-author\n│     └─ .changelog-entry-content\n│        ├─ .changelog-entry-title\n│        ├─ .changelog-entry-description\n│        ├─ .changelog-entry-media\n│        └─ .changelog-entry-body.rendered-mdx\n└─ .changelog-pagination\n   └─ .changelog-pagination-inner\n      └─ .changelog-pagination-count\narticle.changelog-single (entry page)\n├─ .changelog-back\n├─ .changelog-entry-meta\n└─ .changelog-entry-title … .changelog-entry-body\n.changelog-entry-nav\n├─ .changelog-entry-nav-older\n└─ .changelog-entry-nav-newer`,
  },
  {
    id: 'search',
    title: 'Search button and modal',
    description:
      'Search launch control, modal shell, result states, and hit content.',
    dom: `.search-button\n.search-modal\n├─ .search-modal-backdrop\n└─ .search-modal-card-container\n   └─ .search-modal-card\n      ├─ .search-modal-input-container\n      └─ .search-modal-results`,
  },
  {
    id: 'footer',
    title: 'Footer',
    description:
      'Publication identity, navigation groups, social links, and copyright, or a custom footer rendered from `_footer.html` (Premium).',
    dom: `.site-footer\n└─ .site-footer-inner\n   └─ .site-footer-content-grid\n      ├─ .site-footer-publication-section\n      └─ .site-footer-navigation-section\n.site-footer.site-footer--custom (_footer.html)\n└─ .site-footer-inner\n   └─ .site-footer-custom`,
  },
  {
    id: 'page-actions',
    title: 'Backlinks, edit controls, and comments',
    description: 'Blocks rendered after the main page content.',
    dom: `.layout-inner-center (structural wrapper)\n├─ main.page-main (structural wrapper)\n├─ .page-edit-button-container\n├─ .page-backlinks-container\n│  └─ .page-backlinks-list\n└─ .page-comments-container`,
  },
  {
    id: 'embeds',
    title: 'Graph, canvas, PDF, file pages, image lightbox, and media embeds',
    description: 'Graph panels/modals and document/media rendering surfaces.',
    dom: `.graph-mini-panel / .graph-modal\ndetails.graph-inline (narrow screens, in .layout-inner-center)\n├─ summary\n└─ .graph-inline__content > .graph-mini-panel\n.canvas-node-content\n.image-lightbox-trigger (zoomable image)\n.image-lightbox (dialog)\n.pdf-viewer\n├─ .pdf-header\n└─ .pdf-scroll-area\n   └─ .pdf-page\n.file-page (PDF, CSV or TSV file page)\n├─ .file-page-header\n│  ├─ .file-page-meta\n│  └─ .file-page-download\n├─ .file-page-note (CSV/TSV cut at 5 MB)\n└─ .pdf-viewer (PDF) / table (CSV, TSV)`,
  },
  {
    id: 'errors',
    title: 'Error and not-found pages',
    description: 'Public error cards, diagnostic stacks, and 404 presentation.',
    dom: `.error-page / .not-found\n└─ *-inner\n   ├─ *-title\n   ├─ *-subtitle\n   └─ *-description`,
  },
  {
    id: 'states',
    title: 'Shared states and layout variants',
    description:
      'Conditional presence, open/current, image, and layout modifiers.',
    dom: `Owning semantic hook\n└─ .is-* / .has-* / .no-* / .image-full / .overlay-*`,
  },
  {
    id: 'compatibility',
    title: 'Compatibility utilities (not public API)',
    description:
      'Selectors retained for exhaustive drift tracking but excluded from the semantic theme-author contract.',
    sketchTitle: 'CSS layer',
    dom: `@layer utilities\n├─ .prose\n└─ .overflow-hidden`,
  },
];

const COMPATIBILITY_CLASSES = new Set(['overflow-hidden', 'prose']);
const HERO_VARIANTS = new Set(['image-full', 'overlay-dark', 'overlay-light']);

const STATE_OWNERS = {
  'has-image': '.page-hero',
  'image-full': '.page-hero',
  'overlay-dark': '.page-hero.image-full',
  'overlay-light': '.page-hero.image-full',
  'has-sidebar': '.layout-inner',
  'has-sidebar-and-toc': '.layout-inner',
  'has-toc': '.layout-inner',
  'is-toc-rail': '.layout-inner',
  'has-right-panel': '.layout-inner.layout-reading',
  'is-left': '.page-toc-container.is-rail',
  'is-page-menu': '.sidebar-drawer',
  'is-rail': '.page-toc-container',
  'is-disabled': '.list-component-pagination-button',
  'is-collapsible': '.site-tree-item-self / .mobile-nav-tree-item-self',
  'is-current': '.site-tree-item-self / .mobile-nav-tree-item-self',
  'is-open': 'navigation dropdowns and collapsible tree items',
  'is-plain': '.rendered-mdx',
  'is-unreleased': '.changelog-entry',
  'is-scrolled': '.site-navbar',
  'no-nav': '.site-layout',
};

export function extractClassNames(css) {
  const scrubbed = css
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/url\((?:\\.|[^)])*\)/gi, ' ')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  const names = [...scrubbed.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)\b/g)].map(
    (match) => match[1],
  );
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

export function classifyClassName(name) {
  if (COMPATIBILITY_CLASSES.has(name)) return 'compatibility';
  if (HERO_VARIANTS.has(name)) return 'states';
  if (/^(is-|has-|no-nav$)/.test(name)) return 'states';
  if (/^(site-layout|site-body|layout-)/.test(name)) return 'layout';
  if (/^(site-navbar|mobile-nav|theme-switch|visitor-logout)/.test(name))
    return 'navigation';
  if (
    /^(site-subnav|site-tree|site-sidebar|sidebar-drawer|site-contents-menu|reading-rail)/.test(
      name,
    )
  )
    return 'sidebar';
  if (/^(page-toc|toc(?:-|$))/.test(name)) return 'toc';
  if (/^list-component|^listing-page(?:$|-)|^listing-layout$/.test(name))
    return 'listings';
  if (/^post-/.test(name)) return 'post';
  if (/^tags?-/.test(name)) return 'tags';
  if (/^changelog/.test(name)) return 'changelog';
  if (/^search/.test(name)) return 'search';
  if (/^site-footer/.test(name)) return 'footer';
  if (/^page-(backlinks|comments|edit)/.test(name)) return 'page-actions';
  if (/^(graph-|pdf-|canvas-|image-lightbox|file-page)/.test(name)) return 'embeds';
  if (/^(error-|not-found)/.test(name)) return 'errors';
  if (
    /^(page-(header|hero|actions)|rendered-mdx|heading-link|pre-|contains-task-list)/.test(
      name,
    )
  ) {
    return 'content';
  }
  if (/^image-figure/.test(name)) return 'content';
  return 'unclassified';
}

function classKind(name) {
  if (COMPATIBILITY_CLASSES.has(name)) return 'Compatibility';
  if (HERO_VARIANTS.has(name)) return 'Variant';
  if (/^(is-|has-|no-)/.test(name)) return 'State';
  if (name.includes('--')) return 'Variant';
  if (name.includes('__')) return 'Element';
  return 'Hook';
}

export function generateReference(css) {
  const classNames = extractClassNames(css);
  const compatibilityCount = classNames.filter((className) =>
    COMPATIBILITY_CLASSES.has(className),
  ).length;
  const semanticCount = classNames.length - compatibilityCount;
  const grouped = new Map(GROUPS.map((group) => [group.id, []]));
  for (const className of classNames) {
    const group = classifyClassName(className);
    if (!grouped.has(group)) {
      throw new Error(`Unclassified theme class: .${className}`);
    }
    grouped.get(group).push(className);
  }

  const sections = GROUPS.filter(
    (group) => grouped.get(group.id).length > 0,
  ).map((group) => {
    const isStateGroup = group.id === 'states';
    const rows = grouped
      .get(group.id)
      .map((className) => {
        if (isStateGroup) {
          return `| <code>.${className}</code> | ${classKind(className)} | ${STATE_OWNERS[className]} |`;
        }
        return `| <code>.${className}</code> | ${classKind(className)} |`;
      })
      .join('\n');
    const ownerHeader = isStateGroup ? ' Owner |' : '';
    const ownerDivider = isStateGroup ? ' --- |' : '';
    return `## ${group.title}\n\n${group.description}\n\n**${group.sketchTitle ?? 'DOM shape'}**\n\n\`\`\`text\n${group.dom}\n\`\`\`\n\n| Class | Kind |${ownerHeader}\n| --- | --- |${ownerDivider}\n${rows}`;
  });

  return `---
title: Semantic theme class reference
description: Stable Flowershow CSS hooks grouped by the UI areas that emit them.
---

Flowershow themes start with [custom properties](/docs/reference/custom-styles),
then use semantic classes when a component needs more specific treatment. This
page is generated from
[\`default-theme.css\`](https://github.com/flowershow/flowershow/blob/main/apps/flowershow/styles/default-theme.css)
and currently documents **${classNames.length} styled class selectors**:
**${semanticCount} stable semantic hooks** and **${compatibilityCount} non-contract
compatibility utilities**.

## Stability contract

The semantic component, element, state, and variant hooks listed here are a
public theme-author API.
Removing or renaming one, or changing what UI element it represents, is a
breaking change for themes. Adding a hook is non-breaking. State and Variant
hooks are stable in name but only appear when their owning component enters
that state; do not assume every page renders every hook.

The list is exhaustive for classes styled by \`default-theme.css\`. The final
compatibility section is drift-checked but explicitly excluded from the public
API. Emitted-only class names and raw utility classes used inside component
source are not an authoring contract unless they appear in a semantic table on
this page.

Structural wrappers shown in DOM sketches but absent from their accompanying
tables provide nesting context only; they are not stable hooks. Structure is
still controlled by Flowershow core: these hooks change presentation, not which
components render or their order.

Kinds used below:

- **Hook** — component or semantic element.
- **Element** — BEM-style child written with \`__\`.
- **Variant** — alternative treatment written with \`--\`.
- **State** — conditional \`is-*\`, \`has-*\`, or \`no-*\` hook.
- **Compatibility** — styled utility retained for compatibility, not public API.

## Related non-class hooks

Callouts use data attributes rather than classes:

- \`[data-callout]\`
- \`[data-callout-type="note"]\` (and other callout types)
- \`[data-callout-title]\`
- \`[data-callout-body]\`

Scope callout overrides below \`.rendered-mdx\` so they outrank the base
attribute selectors without relying on source order.

${sections.join('\n\n')}

---

Generated by \`node scripts/theme-class-reference.mjs --write\`. Run
\`pnpm docs:theme-classes:check\` to verify that this page matches the current
stylesheet.
`;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultPaths = {
  cssPath: resolve(repositoryRoot, 'apps/flowershow/styles/default-theme.css'),
  outputPath: resolve(
    repositoryRoot,
    'content/flowershow-app/docs/reference/theme-class-reference.md',
  ),
};

export async function runCli(args, options = {}) {
  const cssPath = options.cssPath ?? defaultPaths.cssPath;
  const outputPath = options.outputPath ?? defaultPaths.outputPath;
  const log = options.log ?? console.log;
  const error = options.error ?? console.error;
  const mode = args[0];

  if (mode !== '--write' && mode !== '--check') {
    error('Usage: node scripts/theme-class-reference.mjs --write|--check');
    return 2;
  }

  const css = await readFile(cssPath, 'utf8');
  const expected = generateReference(css);

  if (mode === '--write') {
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, expected);
    log(`Wrote ${outputPath}`);
    return 0;
  }

  let actual = '';
  try {
    actual = await readFile(outputPath, 'utf8');
  } catch (readError) {
    if (readError.code !== 'ENOENT') throw readError;
  }

  if (actual !== expected) {
    error(
      `Theme class reference is out of date: ${outputPath}\nRun: pnpm docs:theme-classes`,
    );
    return 1;
  }

  log(
    `Theme class reference is current (${extractClassNames(css).length} classes).`,
  );
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await runCli(process.argv.slice(2));
}
