---
title: One set of content rules, however you publish
date: 2026-12-26
description: Content Include and Content Exclude in your site settings apply to every GitHub sync and every direct publish.
authors:
  - rufuspollock
showToc: false
---

The **Content Include** and **Content Exclude** settings of your site (**Settings → Content**) apply however you publish: GitHub sync, `fl`, the Obsidian plugin, a chat or the dashboard.

- **Check your settings.** On the next sync or full publish, pages your settings leave out are removed from the site. If a page you want goes missing, change the setting and publish again. Your own files are never touched.
- **`config.json` still wins.** If it sets `contentInclude` or `contentExclude`, the dashboard's setting of the same name isn't used.
- **No empty sites by accident.** If the settings leave out every file, nothing is published and you see why.

See [[content-filtering|Content filtering]].
