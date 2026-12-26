---
title: GitHub sync skips clutter such as node_modules
date: 2026-12-26
description: GitHub sync now skips the same files as the fl command line, such as node_modules, logs and .env, and tells you which ones.
authors:
  - rufuspollock
showToc: false
---

GitHub sync now uses the same default skip list as the `fl` command line: `node_modules`, build output (`dist`, `build`, `coverage`), logs, caches, `.env` and system files such as `.DS_Store`. Your **History** page and `fl` now say what was skipped.

If your site already has some of these files, the next sync removes them from the site. Your repository isn't changed.

Want one published, such as a folder of pages called `build`? Name it in `contentInclude`. The steps and the full list are in [[content-filtering#skipped-files|Skipped files]].
