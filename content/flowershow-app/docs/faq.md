# FAQs

### Is there a way to remove the footer all together?

Only with CSS. `display: none`

### Why did my changes from the Obsidian plugin disappear?

Your site is probably connected to a GitHub repository. Flowershow now refuses such publishes unless you confirm, but changes published before, or confirmed anyway, are still replaced by the next push. Each push to the repository replaces the site's files with the repository's files, so notes published from the Obsidian plugin are overwritten. Use one way to publish each site: either commit your notes to the repository, or disconnect GitHub in the site's settings and publish only from Obsidian. See [If your site already syncs from GitHub](/docs/guides/publish-obsidian-vault#if-your-site-already-syncs-from-github).
