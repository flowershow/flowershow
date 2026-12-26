---
title: AI agent folders stay off your site
date: 2026-12-26
description: Folders such as .claude and .cursor are no longer published by default. If your site has some, the next publish removes them.
authors:
  - rufuspollock
showToc: false
---

If you use Claude Code, Cursor, Codex or similar, your project folder holds their settings, notes and sometimes keys. Flowershow no longer publishes them, whether you use GitHub sync, the `fl` command line (from the next version) or upload in the dashboard.

**Already on your site?** The next GitHub sync or `fl` publish removes them from the site. Your own copies stay where they are.

**Want them online?** Name the folder in `contentInclude`. See [[content-filtering#ai-agent-files|AI agent files]].

`CLAUDE.md`, `AGENTS.md` and a plain `skills` folder are published as before.
