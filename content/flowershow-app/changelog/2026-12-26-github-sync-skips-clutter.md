---
title: GitHub sync skips clutter such as node_modules
date: 2026-12-26
description: GitHub sync now skips node_modules, logs, caches and .env, as the fl command line does, and tells you which ones.
authors:
  - rufuspollock
showToc: false
---

GitHub sync now skips files that are rarely meant for a site, as the `fl` command line does: `node_modules`, logs, caches, `.env` and system files such as `.DS_Store`. Committed `build` and `dist` folders are still published. Your **History** page and `fl` now say what was skipped, except for system files.

If your site already has some of these files, the next sync removes them from the site. Your repository isn't changed.

Want one published, such as a script in `node_modules`? Name it in `contentInclude`. The steps and the full list are in [[content-filtering#skipped-files|Skipped files]].
