---
title: Agents
description: How AI agents and coding assistants work with Flowershow.
---

New here? See [publishing with your AI](/ai) for a quick overview.

Flowershow is designed to work well with AI agents and coding assistants. Ask your AI to publish, and it turns your Markdown, HTML and converted documents into a website, then configures and styles the site for you.

## For AI agents

Paste this to Claude Code, Codex, Cursor or any agent with a terminal:

```text
Set up Flowershow here, following
https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md
```

That file is the Flowershow skill: the complete steps to install, publish, configure and connect a domain. An agent can also read it and follow it without installing it.

The short version, for an agent with a terminal:

```bash
# Install fl without sudo (macOS / Linux)
export FL_INSTALL_DIR="$HOME/.local/bin" PATH="$HOME/.local/bin:$PATH"
curl -fsSL https://flowershow.app/install.sh | sh

# Publish without an account (7 days, with a claim link)
fl --anon --yes ./my-folder

# Or publish to your account
fl login
fl --yes ./my-folder
```

Starting from an empty folder? Write a `README.md`, publish it with `fl --anon --yes .`, and you have a live link to share plus a claim link to keep the site. To look something up, use the [docs index](/docs/sitemap.md) and add `.md` to a docs URL (for a section page such as `/docs/agents`, add `/README.md`).

## Get started

- **Claude or ChatGPT app:** add the connector URL `https://flowershow.app/api/mcp`, then ask it to publish. No account needed to try it. See [Publish from Claude and ChatGPT](/docs/agents/mcp).
- **Claude Code, Codex, Cursor and other agents with skills:** ask your agent: "Install the Flowershow skill from https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md". It publishes with the [`fl` CLI](/docs/reference/cli). See [Supported agents](/docs/agents/supported-agents) for per-agent steps.

Without an account, your site gets a live link that lasts 7 days, plus a claim link to keep it.

## Learn more

<div class="not-prose my-6 grid grid-cols-1 gap-4 sm:grid-cols-2 font-heading">
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/markdown-access">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Markdown access</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Every published page is also available as raw markdown — no scraping required.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/mcp">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Claude and ChatGPT (MCP)</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Add the Flowershow connector and publish straight from a chat, no account needed.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/skills">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Skills</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Install the Flowershow skill so your AI assistant can publish and manage sites.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/supported-agents">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Supported agents</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Claude, ChatGPT, Codex, Cursor and more: how to install the skill in each, no Node.js needed.</div>
  </a>
  <a class="not-prose bg-gray-0 shadow group block space-y-2 rounded-md p-6 pt-5 transition-shadow duration-300 hover:shadow-md" href="/docs/agents/html">
    <h3 class="group-hover:text-gray-1000 truncate text-lg font-medium leading-snug">Publishing HTML</h3>
    <div class="line-clamp-3 text-sm font-normal text-gray-900">Publish HTML pages as-is with their CSS, JS and data, or mix HTML into Markdown pages.</div>
  </a>
</div>
