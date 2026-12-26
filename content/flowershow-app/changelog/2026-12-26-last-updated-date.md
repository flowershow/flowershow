---
title: Show readers when a page was last updated
date: 2026-12-26
description: Add "Updated November 30, 2026" to your page headers, set from frontmatter or from when the content last changed.
image: "[[assets/2026-12-26-last-updated-date.webp]]"
authors:
  - olayway
showToc: false
---

Guides and reference pages get revised, and readers want to know how fresh they are. You can now show "Updated November 30, 2026" next to the author and date in the page header.

- Turn it on with **Show Last Updated** in your site settings, or `showLastUpdated: true` in `config.json`.
- State the date yourself with `updated: 2026-11-30` in a page's frontmatter.
- Without that, Flowershow uses the day it saw the content change. Republishing an unchanged file does not move it.
- Pages published before today show a date after their next edit.

See [[page-headers#last-updated|Page headers]] for details.
