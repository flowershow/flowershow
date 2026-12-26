---
title: Ask your AI agent to set up a site
date: 2026-12-26
description: The Flowershow skill now takes an agent from an empty folder to a live site in one go. If you installed it before July, switch to the new copy.
authors:
  - rufuspollock
showToc: false
---

With the [[skills|Flowershow skill]] installed, tell Claude Code, Codex or Cursor "Set up Flowershow here". In an empty folder it writes a few starter pages, publishes them to a temporary site and gives you the link, plus a claim link to keep the site. You don't need an account to start. If you're logged in, it asks before creating a site in your account. Ask for your own domain and it gives you the steps.

If the folder already has files, your agent still tells you what it is publishing, and asks first when something looks private.

**Installed the skill before July?** If you used `npx skills add flowershow/flowershow`, your copy stopped updating when the skill moved to its own repository. Switch with:

```bash
npx skills remove flowershow --global
npx skills add flowershow/skills --global
```

**Fixes**

- The [docs home](/docs) and [agents page](/docs/agents) now show their content to AI agents and search engines, which used to see a blank page. Both start with a quick start.
