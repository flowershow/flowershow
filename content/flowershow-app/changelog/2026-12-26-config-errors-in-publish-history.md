---
title: See config.json mistakes in your publish history
date: 2026-12-26
description: If your site syncs from GitHub and its config.json has a mistake, the sync now stops and tells you what to fix.
authors:
  - rufuspollock
showToc: false
---

If `config.json` in your GitHub repo isn't valid JSON, or `contentInclude` or `contentExclude` isn't a list of paths, the sync now stops and your publish history shows what to fix. The files on your site stay as they are. Fix the file and push again to publish.

If GitHub can't be reached for a moment, the sync retries by itself. Sites without a `config.json` sync as before. See [[config-file|the config.json reference]].
