---
title: Know when GitHub sync will overwrite what you publish
date: 2026-12-05
description: Sites that sync from GitHub now warn you that each sync replaces what you publish from Obsidian, the CLI or a chat, plus a batch of fixes from your reports.
authors:
  - rufuspollock
showToc: false
---

If your site syncs from a GitHub repo, every push replaces the site's files with the repo's. Since plugin 4.0 the Obsidian plugin publishes straight to Flowershow and doesn't commit to GitHub, so the next push quietly undid what you'd published from Obsidian.

- **The dashboard warns you.** The GitHub card in your site settings now says that each sync overwrites publishes from the Obsidian plugin, the CLI or a chat.
- **Pick one way to publish.** Keep GitHub as the source and commit your vault with Obsidian Git, or disconnect GitHub and publish from Obsidian only. [[publish-obsidian-vault|Publish an Obsidian vault]] explains both.

**Fixes**

- Bases card and gallery images are sharp on wide screens; they were loaded at 256px and scaled up.
- An image followed by a caption line no longer causes hydration errors. Images are now wrapped in a `span`, not a `div`: if your CSS targets `p div` around images, change it to `p span`.
- Comments keep working when you disconnect GitHub. There's a new **Giscus Repository** field under Settings → Features → Comments; if comments disappeared after you disconnected GitHub earlier, fill it in. See [[comments|Comments]].
- GitHub org members who aren't owners now see "Request sent" when they ask for the GitHub app, instead of an error.
- Republishing a vault after deleting its site works without restarting Obsidian (in the next plugin release).
- `fl` follows folder symlinks instead of failing, and `fl index.html css/style.css` keeps the `css/` folder (in the next `fl` release). See [[publish-from-terminal|Publish from the terminal]].
