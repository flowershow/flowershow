---
title: Put captions under your images
date: 2026-12-26
description: Wrap an image in a caption callout to show a caption beneath it.
image: "[[assets/2026-12-26-image-captions.webp]]"
authors:
  - olayway
showToc: false
---

Credit a photo, label a chart or say what a picture shows. Put the image in a `caption` callout:

```markdown
> [!caption]
> ![[meadow.jpg|600]]
> The meadow behind the house, *June 2026*.
```

- Captions can include links and formatting.
- Existing pages don't change: captions appear only where you write `[!caption]`.

See [[syntax#image-captions|Image captions]] for details.

**Fixes**

- An HTML image in an MDX page keeps its `class`, so your `custom.css` can style that image. Before, making images click-to-enlarge dropped it.
