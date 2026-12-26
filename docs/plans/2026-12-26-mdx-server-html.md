# MDX pages: put the content in the HTML (flowershow-mds5)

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
