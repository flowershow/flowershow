---
title: Your changes show on the next page load
date: 2026-12-26
description: Publish a page or change a setting, reload your site, and you see the new version. Pages that haven't changed are kept ready for longer.
authors:
  - rufuspollock
showToc: false
---

Flowershow keeps a ready-made copy of your site's content so that pages load quickly. Until now it replaced that copy about once a minute, so a change could occasionally take a moment to appear.

- **Changes show on the next load.** Once a file has been published or a setting saved, the next visit to your site uses the new version. This covers your pages, menus and settings; replaced images and `llms.txt` can still take a few minutes.
- **Unchanged sites are read less often.** The copy is kept for up to an hour instead of a minute, so quiet sites are ready for their next visitor more often.

You don't need to change anything.

**Fixes**

- A page published together with many others could be left out of your site's search when the search service was slow to answer. Flowershow now waits longer and asks a second time.
