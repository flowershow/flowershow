---
title: Getting Started — From GitHub
description: Push to a repo, your site updates automatically.
---

New here? See [what publishing from GitHub gives you](/github).

1. Go to [cloud.flowershow.app](https://cloud.flowershow.app/) and sign in with your GitHub account
2. Click **New Site** and give your site a name
3. Select **Sync with GitHub**, then choose your repository and branch
4. Optionally, set a root directory if you want to publish only part of your repo (e.g. `/docs`)

Your site builds and syncs on every push. Make sure you have a `README.md` or `index.md` at the root (or in the subfolder you choose).

> [!tip]
> Use the [Flowershow template](https://github.com/new?template_owner=flowershow&template_name=flowershow-cloud-template) to start a new repo with the right structure.

> [!warning] The repository is the site's only source
> Each sync replaces the site's files with the repository's files, so anything published to the same site from the Obsidian plugin, the CLI or a chat would be overwritten or removed on the next push. Flowershow refuses those publishes unless you confirm. To edit in Obsidian, commit to the repository instead. See [If your site already syncs from GitHub](/docs/guides/publish-obsidian-vault#if-your-site-already-syncs-from-github).
