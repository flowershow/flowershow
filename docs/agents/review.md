# Reviewing plans and PRs

Every non-trivial piece of work (anything beyond content, docs or dev tooling) goes through these steps, in this order. A session carries its work all the way to a reviewed, green PR without stopping for an OK in between.

1. **Plan:** write a short plan or brief in `docs/plans/`.
2. **Plan review:** a fresh subagent on a strong model (Fable, or Opus if it isn't available) critiques it. Fix what matters, then build.
3. **Build** on a branch, with targeted tests. Push the branch, but don't open the PR yet.
4. **Adversarial code review:** at least one independent subagent (Fable or Opus) that didn't write the code tries to break it, for security (the checklist in `AGENTS.md`) and for quality: regressions, missing cases, overdesign, weight added to the codebase. Fix what matters, log the rest as beads.
5. **Conflict check:** compare your changed files with the other open PRs and active branches. In the PR description, list overlaps and the merge order you suggest. Rebase on `main` before opening.
6. **Open the PR.** This starts the full unit and end-to-end tests. Get it green and confirm that yourself (`gh pr checks N`).
7. **Hand over:** say what it does, what the reviews found, conflicts, and anything to check by eye. The coordinating session merges what is reviewed, green and easy to undo, then checks it on production. Rufus decides anything that is hard to undo: database changes, removing people's files, emails, money.

Stop earlier only for something that can't be undone or that only Rufus can decide: real money, production data, DNS, new GitHub App permissions, a paid service. Otherwise build the recommended option and say what you chose.

**Briefing reviewers:** give them the artifact and the goal, not your conclusion, so they aren't anchored on your reasoning. Log each report on the bead (plans) or as a PR comment (code); findings about unfixed security holes go in the private product beads. Reports start with a short TL;DR and a recommendation, then the details.

## PRs from outside contributors

Many are quick AI output from someone we don't know. Some are good. Assume neither.

1. **Read every line before running it or approving its CI.** Look for dependency, workflow, script and config changes.
2. **Get a separate security review** by a fresh subagent that treats the patch as a possible disguised attack. Nothing merges, and no outside code goes on a branch of ours, before it passes. It checks:
   - anything the stated purpose doesn't explain, in every commit: config, scripts, lockfile, fixtures, hidden characters, encoded strings, network calls
   - script injection, unsafe links, slow patterns, and new ways to see private pages
   - new packages: publisher, release date, install scripts, and whether the published package matches its source
   - what the patch's CI run could reach. Don't press Vercel's "Authorize" on a fork before this review.
3. **Reproduce the problem** on current `main` or the live site. It may be fixed already.
4. **Compare with how we would fix it from scratch**, then take it, improve it, or replace it. An independent reviewer attacks it as in step 4 above.
5. **Improve on their branch** when they allow edits, so the PR and the credit stay theirs. Push only our commit, without merging `main` in.
6. **Always thank them.** When it merges, comment on the PR: what it does for users, one true and specific thing they did well, and what we changed. Name them in a Discord message too. If we don't merge it, thank them just the same and say briefly why.
