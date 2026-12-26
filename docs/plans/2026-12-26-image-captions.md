# Image captions (flowershow-ohof, GH #905)

## Goal
An image can carry a visible caption, rendered as `<figure>`/`<figcaption>`. One main syntax that reads well in Obsidian and on GitHub. Existing pages do not change.

## Syntax: a `caption` callout
```markdown
> [!caption]
> ![[meadow.jpg|600]]
> The meadow behind the house, *June 2026*.
```
The images at the top are the figure; everything after them is the caption (text before an image leaves an ordinary callout) (Markdown allowed: links, emphasis, wiki links). Standard `![alt](src)` works too. Text written on the `[!caption]` line itself is part of the caption, not dropped. Several images in one callout share one caption.

Renders `<figure class="image-figure"> …images… <figcaption class="image-figure-caption">…</figcaption></figure>`. Not the callout box. Caption centred, small, muted, from theme variables. A `[!caption]` callout with no image is left as an ordinary callout. Works in both the Markdown and MDX pipelines (and canvas text nodes).

## Compared
| Syntax | Obsidian | GitHub | Existing pages |
|---|---|---|---|
| **`> [!caption]`** (pick) | a callout box holding image and caption | a quote holding image and caption, `[!caption]` visible | unchanged |
| `![[img\|A caption\|150]]` (in the issue) | no caption without a plugin | shows as raw text | changes: `![[img\|some text]]` pages would grow captions |
| `![alt](img "A caption")` | title not shown | hover only | changes: titles are used today |
| italic line under the image | reads well | reads well | changes, and guesses intent |

GitHub does not render `![[…]]`; authors who care about GitHub use `![alt](src)` inside the callout.

## Tests, docs
Unit tests on both pipelines (markdown-it-style fixtures: wiki embed with width, standard image, multiple images, rich caption, title-line text, no image, nested in a list); docs page; changelog with screenshot; theme class reference.

Plan review (Fable, 2026-12-26) applied.
