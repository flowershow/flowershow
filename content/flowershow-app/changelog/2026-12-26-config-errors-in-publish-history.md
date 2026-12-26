---
title: See config.json mistakes in your publish history
date: 2026-12-26
description: If your site syncs from GitHub and its config.json has a mistake, the sync stops and tells you what to fix.
authors:
  - rufuspollock
showToc: false
---

If `config.json` in your GitHub repo isn't valid JSON (saved as UTF-8), or `contentInclude` or `contentExclude` isn't a list of paths, the sync stops and your publish history shows what to fix. That sync changes no files. Fix the file and push again to publish.

If GitHub can't be reached for a moment, the sync retries by itself. Sites without a `config.json` sync as before. See [[config-file|the config.json reference]].

**Also new**

- If a file had an error the last time you published, your site's dashboard now says so next to **Published**, with a link to **History**. Before, it only showed a green tick.
- History lists files with errors first and shows the full error, for example where the mistake in a page's frontmatter is. See [[page-headers#If your frontmatter has a mistake|how to fix it]].
- When a page's frontmatter has a mistake, `publish` and `draft` are now read the same way as on any other page.
- Pages with a name that ends like a file, such as `Node.js.md` or `package.json.md`, now open. Before, their address gave a 404.
