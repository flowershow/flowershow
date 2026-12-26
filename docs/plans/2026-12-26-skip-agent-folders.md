# Don't publish AI agent folders by default (flowershow-c0f7)

**Problem.** Publishing a project folder also publishes `.claude/`, `.cursor/` and the like. They hold settings, prompts, local notes, sometimes chat logs and keys, and nobody expects them on a website.

**Done when** no folder publish includes them by default, there is one documented way to publish them on purpose, and `fl` says what it skipped.

## What counts

Any path with one of these as a folder or file name, at any depth: `.claude`, `.agents`, `.agent`, `.cursor`, `.codex`, `.gemini`, `.windsurf`, `.continue`, `.cline`, `.clinerules`, `.roo`, `.kiro`, `.junie`, `.opencode`, `.amazonq`, `.augment`, `.qwen`, `.trae`, `.goose`, `.specstory`, `.factory`, `.serena`, `.cursorrules`, `.windsurfrules`, `.mcp.json` (often holds keys), and names starting `.aider` (chat history).

Not skipped: `CLAUDE.md`, `AGENTS.md` and `skills/`. They are ordinary files that people do publish. The path is relative to the published folder, so publishing `.claude/skills` itself (`fl .claude/skills`, or as the site's root directory on GitHub) works as before.

## Publishing them on purpose

Name the path in `contentInclude`. The rule: a file in an agent folder is published only if a `contentInclude` entry that itself names an agent folder covers it.

```json
{ "contentInclude": ["/", "/.claude/skills"] }
```

`/` keeps everything else, and already works that way. A site that already has a `contentInclude` list must add only the path, not `/`, or it would publish everything; the docs and changelog say so. This publishes `.claude/skills` but not `.claude/settings.json`. No new setting, and sites whose `config.json` already lists such a path are unaffected. `contentExclude` still wins.

## Each route

| Route | Today | Change |
| --- | --- | --- |
| `fl` (folder) | Publishes them | Skip while scanning, so big folders such as `.claude/worktrees` aren't read. Print one line naming what was skipped. |
| `fl` (single files) | Publishes what you name | None: naming a file is on purpose. |
| GitHub sync | Publishes them | Skip in `computeFilesToUpsert` and `computeFilesToDelete`. |
| Dashboard upload | Publishes them, up to its file limit | Skip before the file count, and say how many were skipped. To publish them, use `fl` or GitHub. |
| Connector (chat) | Refuses any path with a dot folder | None. |
| Drop a file on the home page | Sends the files you choose | None. |
| Obsidian plugin | Doesn't list hidden folders | None. |

Older `fl` versions keep publishing them until upgraded. The server can't tell those from a deliberate publish, so it doesn't enforce this.

## Sites that already have such files up

The next `fl` publish or GitHub sync removes them from the site, like any file no longer in the folder. `fl sync` lists the deleted files and `fl` prints how many. The originals stay in the folder or repository. Someone who links to such a file on purpose gets a 404 after their next publish, until they add the `contentInclude` line. The changelog says so. If agent files are all that is left, `fl` and GitHub sync stop with a message instead of emptying the site. Dashboard uploads never remove files, so those stay until deleted.

## Code

- `packages/core/src/agent-paths.ts`: `isSkippedAgentPath(path, includes)`, used by the worker and the dashboard.
- `apps/cli/internal/files/agent_paths.go`: the same in Go, with the same test cases, plus a folder check so the scan can stop early. It reads `contentInclude` from each published folder's `config.json` itself, because the scan runs before the existing config code.
- Docs: content-filtering, publish from the terminal, CLI README; CLI and site changelog.

## Conflicts

`fix/content-filter-settings` (flwrprd-5sq, flwrprd-of6) moves `isPathVisible` to core, makes dashboard rules apply everywhere, and changes the config reading in `plan-sync`, `publish.go` and `sync.go`. This plan stays out of those lines: it adds its own files, and touches only `files.go` and the two `compute…` filters. After both merge, `contentInclude` set in the dashboard also works here for GitHub sync. For `fl` the entry must be in `config.json`, because `fl` decides before it contacts the server. Merge order: theirs first, then this one.

## Plan review (Opus, 26 December 2026)

Verdict: build with changes. All four must-fixes are in: reading the opt-in during the scan, never emptying a site, both opt-in cases in the docs, and checking browsed files by their full path in the dashboard. Found on the way: browsing to a folder in the dashboard drops folder names (flowershow-pwf7).
