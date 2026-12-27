---
title: Set up a site from the command line
date: 2026-12-26
description: Create a site from a GitHub repository and connect a custom domain with fl or the API.
authors:
  - rufuspollock
showToc: false
---

You, or an AI agent working for you, can now set up a site without opening the dashboard:

```bash
fl create --from-github octocat/notes --name my-site
fl domain set docs.example.com --name my-site
```

- `fl create --from-github` makes a site that syncs from a repository. If the Flowershow GitHub App can't read the repository yet, you get a link to allow it.
- `fl domain set` connects a domain to a Premium site and prints the exact DNS records to add.
- `fl domain status` checks it on the spot and tells you what is still missing.
- `fl domain remove` takes it off again.
- `fl upgrade` gives you a payment link for Premium or an account plan. Nothing is charged until you confirm on Stripe's page.
- Add `--json` for scripts and agents, or call the API directly.

You need `fl` 2.13.0 or later. More: [[publish-github-repo|Publishing a GitHub repo]] and [[custom-domain|Custom domain]].

**Fixes**

- Switching between `www.example.com` and `example.com` no longer takes the site down.
- Removing a custom domain now fully disconnects it from our hosting, so you can use it elsewhere right away.
- A domain that another site already uses now gets a clear message, and its `www` version counts as in use too.
- Changing which repositories the Flowershow GitHub App can read no longer stops your other sites from syncing.
- Changing a site's root directory no longer empties the site when you mistype the folder or the sync can't start.
- Domains typed with capital letters now work.
- `fl` waits until your files are really published. If a file fails, can't be deleted or isn't confirmed in time, it says which and exits with an error, instead of reporting success.
- Publishing again with `fl`, the Obsidian plugin or an AI assistant now retries files that failed last time, even if you didn't change them. Before, they were skipped as already published.
- `fl` stops and tells you what is wrong when `config.json` has a mistake in it. Before, it ignored the file and published everything, including pages the file excludes. Nothing on your site changes until you fix the file and publish again; if pages it excludes were published, that publish removes them.
- `fl settings` now shows a site that only invited people can open as private. Before, it said `public`, though the site itself was private all along. The annotations line now also says who can really annotate on a private site, instead of "anyone with this link".
- `fl` no longer mixes up two publishes of the same site that run at the same time. It could say everything went well although one of your files had failed; now it reports its own publish. If the other publish replaced some of your files first, `fl` lists them and exits with an error, so run one publish per site at a time in CI.
- Publishing from Claude, ChatGPT or another AI assistant also reports its own result when two publishes of a site run at the same time, and names files that the other publish may have replaced or removed.
