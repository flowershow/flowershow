---
title: Preview cards in your site's own look
date: 2026-12-12
description: Social preview cards now show the page description under the title, use your site's own font and colours, and let you choose which part of the picture to keep.
image: "[[assets/changelog-preview-cards-site-look.webp]]"
authors:
  - rufuspollock
showToc: false
---

The card a page gets when its link is shared now says more and looks like your site, so you don't need to make share images by hand.

- **The description is on the card:** the page's `description` appears under the title, in smaller type. Before, the card showed the title alone.
- **Your font and colours:** a Google Font set as `--font-heading` or `--font-body` in your `custom.css` or theme is used on the card, along with your background, text and accent colours. Nothing to configure.
- **Choose the crop:** set `imagePosition` (for example `left bottom` or `30% 70%`) in a page's frontmatter or in `config.json` to say which part of the picture the card keeps.
- **Home page cards** show the home page's own title, with your site name below it.

See [[seo-social-metadata|SEO and social media metadata]] for the details.
