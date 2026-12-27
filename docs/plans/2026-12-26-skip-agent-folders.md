# Don't publish AI agent folders by default (flowershow-c0f7)

**Problem.** Publishing a project also publishes `.claude/`, `.cursor/` and the like: settings, prompts, chat logs, sometimes keys. Nobody expects them on a website.

**Change.** Their names join the default skip list from #1654, in `packages/core/src/default-skips.ts` and `apps/cli/internal/files/files.go`. The message in History and `fl`, the way to undo it (`contentInclude`) and the docs section are the ones from #1654.

**Not skipped:** `CLAUDE.md`, `AGENTS.md` and a plain `skills/` folder, which people do publish. Publishing `.claude/skills` itself, as the folder given to `fl` or as the root directory on GitHub, works as before, because paths count from the top of the site.

**What could surprise people.** Someone who shares `.claude/skills` on purpose loses it at the next sync or publish. The line in History is amber and says so, and one line in `config.json` brings it back: `["/", "/.claude/skills"]`, or only the path for someone who already has an include list.

**Never empties a site.** If the skip list would take the last pages off a site, GitHub sync stops, changes nothing and says how to publish or remove them. An owner who deletes their own last page isn't stopped. `fl` stops when a folder has nothing left but files such as `config.json` or `LICENSE`.

**Left out of this version**, compared with the first one in #1652: a separate filter and message. Dashboard uploads aren't filtered either, as in #1654.
