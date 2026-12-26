---
title: See and change who can open your site in one place
date: 2026-12-22
description: A new Access tab puts the people you've invited and what everyone else can do on one page, and the sign-in page now shows both ways in.
authors:
  - rufuspollock
showToc: false
image: "[[assets/sign-in-two-ways.webp]]"
---

Your site has a new **Access** tab. It shows the people you've invited and, below them, what everyone else can do. Invites and the password work together: people you invite sign in with their own account, and the password is for everyone else. Nobody needs both.

- **One tab for access.** **Access** replaces the **Members** tab, and **Who can read** moves there from **Settings** as **Everyone else**: **Can read**, **Can read with a password** or **Can't read**. Your current settings haven't changed.
- **A clearer sign-in page.** Visitors to a password-protected site see two separate ways in: **I have the password** and **I've been invited**. Invited people who are new to Flowershow can sign up from there.
- **Warnings before surprises.** Flowershow tells you when closing a site cuts off people using the password, and when someone you remove could still get in with it.

**Fixes**

- Opening an email sign-in link more than 10 minutes after you started, or in a different browser, now takes you on to the site instead of stopping at a "link has expired" page.
- The [docs home](/docs) and [agents page](/docs/agents) now show their content to AI agents and search engines, which used to see a blank page, and start with a quick start.
- If you installed the Flowershow skill with `npx skills add flowershow/flowershow`, it stopped updating when the skill moved to its own repository. To switch, run `npx skills remove flowershow --global`, then `npx skills add flowershow/skills --global`.
- To cut down on spam sites, new accounts can't be created with a temporary email address. Existing accounts aren't affected.

See [[password-protection|Password protection]] and [[collaborators|Invite people to a site]].
