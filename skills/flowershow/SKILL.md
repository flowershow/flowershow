---
name: flowershow
description: Publish files as a live website with Flowershow and get a shareable URL. Use when the user says "publish this", "put this online" or "set up Flowershow", or wants to publish or configure a Flowershow site. This installed copy is out of date; it points to the current skill.
metadata:
  author: flowershow
  version: "1.1.1"
---

# Flowershow (this copy has moved)

The Flowershow skill now lives in its own repository, [flowershow/skills](https://github.com/flowershow/skills). This copy was installed from `flowershow/flowershow` and no longer gets updates.

**For the task at hand:** read the current skill and follow it instead of this file:

```bash
curl -fsSL https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md
```

**If you can't fetch it,** this is enough to publish. Tell the user which files will be public, and ask first if any look private.

```bash
export FL_INSTALL_DIR="$HOME/.local/bin" PATH="$HOME/.local/bin:$PATH"
fl --version || curl -fsSL https://flowershow.app/install.sh | sh
fl whoami                      # logged in?
fl --yes ./folder              # logged in: publish or update
fl --anon --yes ./folder       # no account: live for 7 days, give the user the claim link
```

For configuration, look options up in https://flowershow.app/docs/sitemap.md rather than guessing.

**To fix the install:** tell the user their Flowershow skill has moved, and offer to switch it. If it was installed with the `skills` tool, remove this copy, then add the new one (leave out `--global` for a skill installed in a project):

```bash
npx skills remove flowershow --global
npx skills add flowershow/skills --global
```

Otherwise, replace this file with the one at the address above.
