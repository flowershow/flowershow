# Agent Instructions

## Landing the Plane (Session Completion)

**When ending a work session**, you MUST complete ALL steps below.

**MANDATORY WORKFLOW:**

1. **Note remaining work** - Log follow-ups as beads (`bd create`, with description and acceptance criteria); add `--external-ref gh-N` if it came from a GitHub issue
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update status** - Close finished beads (and GitHub issues via `Fixes #N`), update in-progress items
4. **Clean up** - Clear stashes, remove stale worktrees, prune remote branches
5. **Verify** - All changes committed
6. **Hand off** - TL;DR first (what shipped, what's open, your recommendation), then point at the plan in `docs/plans/` and the beads

## Working style

- **Don't ask without recommending.** Every question to the user carries a **bold recommendation**. Default to deciding, note the decision, and keep going.
- **Plans** live in `docs/plans/YYYY-MM-DD-*.md` (dated snapshots; status lives in beads). Get the spec approved, commit it, then write the plan.
- **Independent review before shipping** non-trivial plans and PRs: see [docs/agents/review.md](docs/agents/review.md).
- **Delegate** multi-part work to subagents and match the model to the task (haiku/sonnet for mechanical work, opus for design, review and research). Check their results yourself (e.g. `gh pr checks`) rather than relaying "waiting".
- **Small content, docs and dev-tooling changes** go straight to `main` with no PR. Code changes get a PR.
- **Verify in the real thing:** check visible changes on the deployed site or a throwaway `fl` preview site, not a Docker/local setup.
- **Infrastructure** (which Cloudflare account, who can deploy what): see [docs/agents/infrastructure.md](docs/agents/infrastructure.md).
- **Giving a site Premium for free:** see [docs/agents/free-premium.md](docs/agents/free-premium.md).
- **Keep this file short:** put long procedures in `docs/agents/*.md` and link them here.

## REST API and api-contract

The Flowershow REST API has a **contract-first** workflow. The contract package (`packages/api-contract/`) is the single source of truth for the API surface. Read [`packages/api-contract/README.md`](packages/api-contract/README.md) for full details.

### When changing an API route in `apps/flowershow/app/api/`

1. **Update the contract first** (or at the same time as the route). Never change route behavior without updating the contract.
2. **Schemas go in `packages/api-contract/src/schemas.ts`** — define Zod schemas and export the inferred TypeScript types.
3. **Route registrations go in `packages/api-contract/src/routes/*.ts`** — register the method, path, operationId, tags, security, request/response schemas.
4. **Wire new route files** into `openapi.ts` if you add a new `routes/*.ts` file.
5. **Build the contract** after changes: `pnpm turbo build --filter=@flowershow/api-contract`
6. **In the API route**, import schemas for request validation (`.safeParse()`) and types for response typing (`satisfies` / `: Type`).

### Contract conventions

- **Request validation**: Use `schema.safeParse(body)` on incoming request data. Return 400 with `{ error: 'bad_request', error_description: parsed.error.message }` on failure.
- **Response typing**: Annotate response objects with `satisfies SomeType` or `: SomeType` so TypeScript catches drift.
- **Security**: Routes requiring auth use `[{ bearerToken: [] }]` (CLI/PAT) or `[{ sessionCookie: [] }]` (browser). Some accept both.
- **Tags**: Match the existing tags in `openapi.ts` — `CLI Auth`, `User`, `Sites`, `Anonymous Publishing`, `Site Access`, `GitHub App`, `Webhooks`, `Domain`, `SEO`.
- **operationId**: Every route gets a unique camelCase operationId (e.g. `createSite`, `listSites`).

### What NOT to do

- Do NOT write OpenAPI YAML/JSON by hand. The spec is generated from Zod schemas.
- Do NOT define local TypeScript interfaces for request/response shapes in API routes — import them from the contract.
- Do NOT add routes to the Next.js app without a corresponding contract entry (unless it is pure infrastructure like tRPC, NextAuth, or Inngest handlers).

### Verifying changes

After modifying the contract or API routes:

```bash
pnpm turbo build --filter=@flowershow/api-contract
# Then check the Swagger UI to verify the spec looks correct:
# http://cloud.flowershow.local:3000/api/docs
```

## Security Review

Before finishing any task that modifies code, you MUST review your changes for security issues.

**Checklist before finishing any task that changes code:**

1. **Authentication & authorization** — Does the change touch any route, API endpoint, or action that should be protected? Verify auth checks are in place and cannot be bypassed.
2. **Input validation** — Is all user-supplied input validated and sanitized before use? Check for injection risks (SQL, command, path traversal, XSS).
3. **Secrets & credentials** — Are any secrets, tokens, or keys accidentally logged, exposed in responses, or hardcoded?
4. **Privilege escalation** — Could a user access or modify another user's data? Verify tenant/ownership checks on all data operations.
5. **Dependency on contract security** — For API routes, confirm the `security` field in the contract matches the actual auth enforcement in the route handler.
6. **Third-party data** — Is data from external sources (GitHub, webhooks, user content) treated as untrusted?

If you identify a security issue in your own changes, fix it before committing. If you find a pre-existing issue outside your change scope, note it in your hand-off with its severity (critical / high).

## Documentation

Many packages and apps have their own `README.md` that documents public-facing behavior (tools, commands, configuration, etc.). When you add, remove, or change functionality, you MUST update the relevant README in the same commit or PR.

**Checklist before finishing any task that changes behavior:**

1. Search for `README.md` files in the affected package/app directory.
2. Check whether the README documents the feature you changed (e.g. a tools table, CLI commands list, config options, architecture diagram).
3. If it does, update it to reflect your changes.

This applies to any user-visible change: adding/removing tools, renaming commands, changing defaults, altering API surface, etc.

## Agent skills

### Issue tracker

**Beads (`bd`) is the work tracker**: plan, claim (`bd update <id> --claim`), log and close work there. **GitHub Issues is the public front door** for user reports. When a GitHub issue becomes work, create a bead with `--external-ref gh-N`, and the fix PR says `Fixes #N`. Internal work only needs a bead. See `docs/agents/issue-tracker.md`.

**When you start work on a GitHub issue, also claim it there:** assign it to `@me` and set its project Status to "🏗 In progress". Commands are in `docs/agents/issue-tracker.md#claiming-an-issue`.

### Triage categories and labels

**Category** is set via GitHub **issue types**, not labels: `Bug` and `Enhancement` are issue types. Do not create or apply labels of the same names.

**State** uses canonical label strings (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo — one `CONTEXT.md` + `docs/adr/` at root. See `docs/agents/domain.md`.

## Changelog and Docs Pages

Every user-facing change must be recorded in the changelog, but **a change is not an entry**. The changelog is written for users: one entry per thing worth announcing. If the change introduces or meaningfully updates a feature users need to understand or configure, also create or update a docs page.

To write or review a tutorial, how-to or feature overview page, use the `write-tutorial` skill (`.claude/skills/write-tutorial/SKILL.md`): doc-type choice, template, Flowershow specifics and a 10-check rubric.

### Changelog entry

1. **Extend before you add.** Check `content/flowershow-app/changelog/` (and open PRs) for an entry from the last few days on the same theme. If one exists, add your change to it.
2. **Fixes and small improvements are bullets, not entries.** Add them under a `**Fixes**` heading in the most related entry. A fix gets its own entry only if users must act or were seriously affected (data loss, security, breaking change).
3. **New entries are for new capabilities.** Title them by what users can now do ("Publish without an account"), not by what changed in the code.
4. **Add a screenshot when it helps users see the change**, e.g. a new UI or a visible result (`image:` in frontmatter, a ~1440px `.webp` in `content/flowershow-app/assets/`). Take it from the live page or a throwaway `fl` preview site. Skip it for config options and other changes a picture wouldn't explain.
5. **Don't announce small fixes** few users could have hit. If you merge or delete entries, drop their redirects too.

Create `content/flowershow-app/changelog/YYYY-MM-DD-short-slug.md`:

```markdown
---
title: What users can now do
date: YYYY-MM-DD
description: One-sentence summary shown in the changelog list.
authors:
  - olayway
showToc: false
---

A short intro to what's new and why it matters, then bullets. Link to docs rather than repeating them: [[docs-page-slug|Docs page title]].

**Fixes**

- One line per fix.
```

### Docs page

If the change introduces a feature users need to understand or configure, create `content/flowershow-app/docs/<feature-slug>.md`. Follow the style of existing pages in that directory: frontmatter with `title` and `description`, then concise prose with practical examples.

**What must be recorded:**
- New configuration options or file conventions (e.g. `robots.txt`, `config.json` fields)
- New or changed UI behavior
- New CLI commands or flags
- Bug fixes that change previously broken or surprising behavior users may have worked around


### Blog post

Every flowershow.app blog post gets its own public-domain woodblock-print cover in `image:`. How to pick and add one: [docs/blog-covers.md](docs/blog-covers.md). Slugs are plain (no date prefix); the date goes in frontmatter only.
