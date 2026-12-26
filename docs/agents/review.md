# Reviewing plans and PRs

Every non-trivial piece of work (anything beyond content, docs or dev tooling) goes through these steps, in this order. A session carries its work all the way to a reviewed, green PR without stopping for an OK in between; Rufus approves the final merge.

1. **Plan:** write a short plan or brief in `docs/plans/`.
2. **Plan review:** a fresh subagent on a strong model (Fable, or Opus if it isn't available) critiques it. Fix what matters, then build.
3. **Build** on a branch, with targeted tests. Push the branch, but don't open the PR yet.
4. **Adversarial code review:** at least one independent subagent (Fable or Opus) that didn't write the code tries to break it, for security (the checklist in `AGENTS.md`) and for quality: regressions, missing cases, overdesign, weight added to the codebase. Fix what matters, log the rest as beads.
5. **Conflict check:** compare your changed files with the other open PRs and active branches. In the PR description, list overlaps and the merge order you suggest. Rebase on `main` before opening.
6. **Open the PR.** This starts the full unit and end-to-end tests. Get it green and confirm that yourself (`gh pr checks N`).
7. **Hand over:** say what it does, what the reviews found, conflicts, and anything to check by eye. Rufus does or approves the merge.

Stop earlier only for something that can't be undone or that only Rufus can decide: real money, production data, DNS, new GitHub App permissions, a paid service. Otherwise build the recommended option and say what you chose.

**Briefing reviewers:** give them the artifact and the goal, not your conclusion, so they aren't anchored on your reasoning. Log each report on the bead (plans) or as a PR comment (code); findings about unfixed security holes go in the private product beads. Reports start with a short TL;DR and a recommendation, then the details.
