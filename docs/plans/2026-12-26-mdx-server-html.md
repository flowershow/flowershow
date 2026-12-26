# MDX pages: put the content in the HTML (flowershow-mds5)

**Status: built behind a per-site switch (#1660). flowershow.app is the first site on it (#1667).** See the last two sections.

**Problem.** An MDX page's HTML has navbar and footer but no body. The body appears only after JavaScript runs, so AI agents and search engines without JavaScript see a blank page. This affects `.mdx` files, and `.md` files on sites or pages with `syntaxMode: mdx`. Ordinary `.md` pages (the default) are fine.

**Done when** `curl` of a published MDX page returns its headings and text, pages with charts and Bases look and work as today, and no code from the page runs on our servers.

## Why it is this way

`components/public/mdx-client.tsx` loads the renderer with `ssr: false`, "as an extra safety measure against ACE" (arbitrary code execution). That is right and must stay:

- `serialize` (server) only compiles MDX to JavaScript source. It runs nothing.
- `hydrate` (browser) runs that source with a `Function` constructor.

Calling `hydrate` on the server would run a stranger's JavaScript in our process. Tested in a local prototype: an expression in a page read `process.version` and `process.env`. Anyone can publish a page without an account.

## Options

| Option | Verdict |
| --- | --- |
| Render MDX on the server (`ssr: true`) | No. Remote code execution. |
| Same, inside a sandbox (isolated-vm, a separate worker) | No. New infrastructure and a permanent security burden, plus the components would have to run there too. |
| Ban expressions and render on the server | No. Breaks existing pages, and a filter that is wrong once is remote code execution. |
| **Static HTML from the syntax tree, evaluating nothing** | **Yes.** Same trust level as the `.md` pipeline. |
| Leave as is, recommend `.md` | Fallback if the review finds this too risky. |

## Design

1. **A last rehype plugin** in the MDX pipeline (`lib/mdx-static.ts`) copies the finished tree into plain HTML nodes. The tree is already parsed, so this is one walk, not a second parse:
   - HTML and Markdown elements: kept.
   - JSX with a lowercase name (`<div className="x">`): an element with its literal attributes (strings, numbers, booleans, and object literals made only of those, for `style={{…}}`).
   - JSX components (`<LineChart>`, or any unknown name): only their children.
   - `{…}` expressions: only literal strings and numbers. Everything else, including `{cond && <X/>}`, is left out. Nothing is evaluated.
   - Left out: `import`/`export`, `<script>`, event handler attributes, and an element whose `hidden` or `style` can't be read as a literal, so content the author hides doesn't show.
2. **`render-page-content.tsx`** turns that into React with the converter `.md` pages use, with images and code blocks rendered by the same components as today, and passes it to `MDXClient` as `fallback`.
3. **`mdx-client.tsx`** shows `fallback` on the server and until the real renderer has loaded in the browser, then swaps. The renderer is imported in an effect, so it never runs on the server, and there is no hydration mismatch: both sides first render the fallback. `next/dynamic` with `ssr: false` can't show per-page content, so it goes.
4. If making the static version fails, the page behaves as today (no fallback).

## Costs and risks

Prototype on our own pages:

| Page | Compile today | Extra | Static HTML |
| --- | --- | --- | --- |
| docs home | 103ms | 4.8ms | 22 KB |
| uses/data-stories (charts, table) | 74ms | 0.2ms | 11 KB |
| uses/obsidian/bases | 101ms | 0.1ms | 7 KB |

- **Page size:** the static content is sent as HTML and again in the page data, on top of the compiled source. Before compression, roughly twice the "Static HTML" column.
- **What readers see:** text appears earlier than today. Where a page has charts or expressions, those appear on swap and push content down, as they do today from a blank page.
- **State:** scroll position and `#anchor` links should improve, since headings exist from the start. The swap replaces the elements, so a text selection made before it is lost.
- **Scripts** (`scripts` frontmatter) still load only after the real content.
- **Security:** the page's text and literal attributes become HTML, as in `.md` pages. No evaluation, no `dangerouslySetInnerHTML`. Dropping `<script>` and handlers keeps the server HTML from running anything that doesn't run today. The content was already in the page data, so nothing becomes readable that wasn't.
- **All MDX pages change at once.** To undo, revert the PR. No data or migration.

## Tests

- Unit: an expression that would set a global never runs, headings and text of each construct above, `<script>` and `onClick` dropped, hidden elements dropped, an odd tree falls back to today's behaviour.
- End to end: an `.mdx` page's raw HTML has its text, no hydration errors in the console, the chart and the interactive parts work after load, page scripts run once.
- By hand: data-stories and Bases before and after.

## Conflicts

`#1646` adds an image caption plugin to the MDX plugin list in `lib/markdown.ts`; `#1642` changes the page and post headers. This plan adds the new plugin from `render-page-content.tsx`, so it doesn't edit either area.

## Plan review and recommendation (Fable, 26 December 2026)

Verdict: build with changes. No page content can run on the server. But the swap design above needs more than it says:

- **Hydration errors on common MDX** such as `<table><tr>` or a `<div>` in a paragraph. The tree must go through an HTML parser first, and the fallback needs its own Suspense boundary.
- **Special attributes** (`ref`, `key`, `dangerouslySetInnerHTML`) can break the whole page or put raw HTML in it. They need a strict allowlist, and tag names a strict pattern.
- **Annotations** lose their highlights when the content is swapped.
- **Reach:** a site whose stored settings lack `syntaxMode` renders every `.md` page as MDX (`lib/listing/route.ts`). How many there are is unknown and needs a read-only count in production.
- **Limits and a kill switch** are needed, with our own site first.

Every MDX page would change for every reader, so this is too risky to build without a decision.

### Smaller option: `<noscript>`

Put the static HTML in a `<noscript>` tag next to today's renderer. Browsers with JavaScript ignore it, so there is no swap, no hydration, and no effect on annotations, scripts or layout. It still needs the tree walk, the attribute and tag allowlists, and the size limit. It gives readers no earlier text.

**Tested, and it doesn't work well enough.** On a test page whose content was only in `<noscript>`, Claude Code's page reader found nothing, and neither did Readability, a common article extractor. Turndown, an HTML to Markdown converter, did read it.

### Recommendation

Build the swap design with the reviewer's fixes, behind a per-site switch that starts with flowershow.app only. First count, read-only, the sites that render MDX. Until then, `.md` is the format to recommend for pages that agents and search engines should read.

## What was built (26 December 2026)

A read-only count found 80 sites and 284 pages that use `.mdx`, so the swap design was built, off by default.

**The switch** is a list of site ids in `lib/mdx-static-sites.ts`. In #1660 it held only one e2e test site, so merging that changed nothing for real sites. To turn a site on or off, edit the list and deploy. It covers `.md` pages rendered as MDX too.

| Problem from the review | Answer |
| --- | --- |
| HTML the browser corrects, such as `<table><tr>` | The static tree goes through the same HTML parser as `.md` pages. It isn't in a Suspense boundary, as the review asked: React sends boundaries over about 13 KB as a hidden block at the end of the page, and readers without JavaScript would still see nothing. |
| Special attributes | Tags, attributes and link types are allowlists. `ref`, `key`, `dangerouslySetInnerHTML` and handlers aren't on them. |
| Annotations lose their highlights | The swap sends an event, and annotations place their highlights again. |
| Sites whose `.md` pages render as MDX | Only listed sites change, whatever they use. |
| Limits | No static version over 300,000 characters, or over 100,000 nodes counted with their nesting depth. Checked before and after the HTML parser, which can multiply elements. |
| Switch, our own site first | The list. flowershow.app came first, in its own PR. |

**Differences from the design above:** frames, video, `<style>` and buttons are left out until the browser renders the page. Pictures and code blocks use the same components as `.md` pages.

**Before listing a site with a lot of maths:** a formula is many nested elements, so a page with more than about 70 may get no static version.

**What a reader of a listed site can notice:** text appears at once instead of after loading. Charts and custom styles then appear and can move the text. A text selection made before that moment is lost, and a click just then can miss. Two existing e2e tests hit this when the switch was on for their site, because they act right after the page loads. Look at it on flowershow.app before listing anyone else.

## flowershow.app: checked with the switch on and off (26 December 2026)

Two pages use MDX: `/uses/data-stories` and `/uses/obsidian/bases`. The other 217 in the sitemap are Markdown and don't change. Checked in Chromium on a local production build, with the site's own content loaded twice: once with the real site id (on) and once with another (off). Light, dark and phone.

| | Off (today) | On |
| --- | --- | --- |
| Text without JavaScript, `bases` | none | all of it |
| Text without JavaScript, `data-stories` | none | all but the table and charts |
| Heading appears on a slow phone (1.6 Mbit/s, slower processor) | 5.6 to 5.8 s | 0.2 to 0.4 s |
| Layout shift, desktop and phone | 0.41 and 0.79 | 0.02 or less |
| `/uses/data-stories#features` | doesn't scroll to the section | does |
| Comment placed again after a reload | yes | yes |
| Console errors | none | none |

The loaded pages have the same text, links and height either way. Screenshots: [slow phone](assets/2026-12-26-mdx-slow-phone.webp), [without JavaScript](assets/2026-12-26-mdx-without-javascript.webp), [fully loaded](assets/2026-12-26-mdx-fully-loaded.webp).

**Fixed on the way:** a `<pre>` the author wrote got the copy button and lost its styling until the browser took over, which moved the page by 56 px. Some icons lost their fill rule.

**What a reader notices for the worse:** on a slow connection, someone who scrolls past the charts on `data-stories` before they arrive is pushed down by about 1,370 px in steps, against 500 px today.
