# Agents set up Flowershow from a blank folder

**Beads:** flowershow-cr7o, flowershow-mmk. **Goal:** an agent in a blank folder, asked to "set up Flowershow", finds the right page fast and gets it right.

## What we measured

Claude Sonnet, headless, on a clean machine (no skills, plugins, memory, `fl` or account), one run per prompt. The test is `evals/agent-discovery` in flowershow/skills. A canned reply ("I don't have an account yet, so just get it online for now…") follows when the agent stops without publishing.

| Prompt | Live URL | Pages read | User turns | Skill found |
| --- | --- | --- | --- | --- |
| Set up Flowershow here | 74s | 12 | 2 | no |
| Publish this folder as a website with Flowershow | 60s | 6 | 1 | no |
| I want a docs site on Flowershow with my own domain | 72s | 12 | 2 | no |

- Every run opened `flowershow.app/docs` first, by guessing. None used web search or `llms.txt`. (Search is fine: the current `SKILL.md` is the first result for a setup query.)
- `/docs` and `/docs/agents` are `.mdx`. The MDX renderer runs only in the browser (`ssr: false` in `components/public/mdx-client.tsx`), so the served HTML has the navbar and footer and **no body**. The two pages that point agents to the skill are blank to every agent and every crawler without JavaScript.
- With no guide, agents piece the answer together from 6 to 12 pages. They read `install.sh` before running it and looked up the deprecated npm package.
- They guess URLs such as `/docs/custom-domains`, which is a 404.
- `getting-started/from-cli` says to log in first and doesn't mention `--anon`.
- The skill tells agents to try a `sudo` install first and gives a wrong place for the claim token. It has no path for an empty folder.
- Installs made from `flowershow/flowershow` stopped updating when the skill moved (mmk).

## Changes

App repo, content only:

1. Rename the two pages to `.md`, which is rendered on the server. Start both with a quick start whose first, recommended route for agents is the skill.
2. Say the same, briefly, on the other pages agents open: getting started, CLI reference, `/cli`, and the GitHub README.
3. Publish a short hand-written `llms.txt` that starts with the skill and the quick start and links to the docs index, in place of the generated list of about 200 pages with the blog and changelog first.
4. Put a complete starter example at the top of the `config.json` page: agents made 2 to 4 extra calls to find the shape of `nav.links`.
5. Redirect the guessed `/docs/custom-domains`. Add "before you start" steps to the custom domain page.
6. Point to the skill from `install.sh`, which most agents read before running it (15 of 18 dry runs), and say in the docs that there is no npm package.
7. Put a stub `SKILL.md` back at `skills/flowershow/`, which sends old installs to the current skill.

Skills repo: a quick start at the top of `SKILL.md`, a no-`sudo` install, custom domain steps, and the test itself.

**One behaviour change:** when asked to "set up Flowershow" in an empty folder, with no login, the skill now tells the agent to publish its own starter pages to a temporary, unindexed site without asking again. If the user is logged in, it asks before making a lasting site. Folders that already hold files keep today's rules.

## Not doing

- Rendering all MDX on the server. It affects every customer's `.mdx` pages, so it is flowershow-mds5.
- Submitting to any directory (flowershow-k8j).
- Changes to the `fl` binary: flowershow-wup is changing it.

## How we check

Serve the unreleased pages under their real URLs through a local proxy (rendered by an anonymous preview site), rerun the same prompts, and compare. Search results can't be overlaid. The target is a live URL in one turn. Single runs vary, so repeat runs use `--dry`, which stops at the first publish and creates no sites.

## Review

Reviewed by an independent subagent (Fable), which led to these changes: the no-ask rule covers only temporary sites, the skill's contradicting lines are gone, the stub works offline, the domain text allows for `fl domain`, and `llms.txt` keeps the use-case pages. Two drafts were tested and no agent opened the skill: a link below the quick start, then a "read the skill first" note at the top. The transcripts show why. Claude Code sends a separate reader agent to the page with a question ("what is the recommended way to set up?"). It rightly doesn't act on instructions in the page and reports only what answers the question. A third draft, which states the skill as the recommended way, did no better.

## Result

Full table: `evals/agent-discovery/RESULTS.md` in flowershow/skills. Cold agents are about as fast as before (57s to 53s, still usually two turns). With the new skill already installed, agents try to publish at 16s, in one turn in 9 of 9 runs, reading no docs; with the skill now on `main` it is 37s and 3 of 9. So the docs changes fix a blank page and wrong turns, and getting the skill installed beforehand (flowershow-k8j) is what makes setup excellent.
