---
title: Getting Started — From the Terminal (CLI)
description: Publish any folder of markdown from the terminal. No repo required.
---

> [!tip] AI agents: read the skill first
> The [Flowershow skill](https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md) is one file with the complete steps to set up, publish, configure and connect a domain. Read it before these pages, so you don't have to piece the steps together.

1. Install (macOS / Linux): `curl -fsSL https://flowershow.app/install.sh | sh`. On Windows, see [[reference/cli#installation|installation]].
2. Try it without an account: `fl --anon ./my-folder`. You get a live link that lasts 7 days, and a claim link to keep the site.
3. Or publish to your account: `fl login`, then `fl ./my-folder` (Markdown, HTML, or both)
4. Update later by running the same command again

To install without `sudo`, for example from an AI agent, set a folder you can write to: `curl -fsSL https://flowershow.app/install.sh | FL_INSTALL_DIR="$HOME/.local/bin" sh`.

See [[reference/cli|CLI reference]] for all commands and options.
