---
title: AI agent folders stay off your site
date: 2026-12-26
description: GitHub sync and fl now skip .claude, .cursor and similar folders, which can hold private notes, chat logs and keys.
authors:
  - rufuspollock
showToc: false
---

Folders and files that AI coding tools keep in a project, such as `.claude`, `.agents`, `.cursor`, `.codex` and `.mcp.json`, no longer end up on your site. They can hold private notes, chat logs and keys. GitHub sync skips them now, and `fl` does from its next release.

If your site already has some, the next sync or publish removes them from the site. Your files aren't touched. `CLAUDE.md`, `AGENTS.md` and a plain `skills` folder are published as before.

Do you share your `.claude/skills` on purpose? Name the folder in `contentInclude`: see [[content-filtering#publish-a-skipped-file|Publish a skipped file]].
