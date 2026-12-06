---
title: Publishing Your Obsidian Vault
date: 2025-03-11
updated: 2026-12-05
authors:
  - rufuspollock
  - olayway
image: /assets/publish-obsidian-vault-with-flowershow.jpeg
description: Learn how to publish your Obsidian Vault quickly and easily using Flowershow. We'll go through four simple steps to get your notes online. Let's get started!
---

Hi everyone! In this tutorial, we'll show you how to publish your Obsidian Vault quickly and easily using Flowershow. We'll go through four simple steps to get your notes online. Let's get started!

## STEP 0: What the Result Will Be

Before we start, below is my sample Obsidian Vault that I want to publish and the following image is what it will look like in a couple minutes once I've published it online with Flowershow.

<img width="1522" alt="image" src="https://github.com/user-attachments/assets/c7790fb4-4d12-42dc-955e-38f45fa41aed" />

![image](https://github.com/user-attachments/assets/d9ce266b-e264-4962-bbc1-96ea3cf6c1da)

## STEP 1: Install the Flowershow Plugin

1. Open Obsidian.
2. Go to **Settings** \> **Community Plugins**.
3. Search for "Flowershow" and click **Install**.
4. Enable the plugin once installed.

<img width="1692" alt="image" src="https://github.com/user-attachments/assets/df12dd6d-9417-46f8-bd9b-332cf75c9348" />

## STEP 2: Sign Up for Flowershow Cloud

1. Visit [cloud.flowershow.app](https://cloud.flowershow.app/) and create an account.

## STEP 3: Generate a Personal Access Token

1. Go to [cloud.flowershow.app/tokens](https://cloud.flowershow.app/tokens).
2. Create a new Personal Access Token.
3. Copy the token (it starts with `fs_pat_`).

## STEP 4: Configure the Plugin & Publish

1. Go back to Obsidian and open **Flowershow plugin settings**.
2. Enter your Personal Access Token and choose a site name.
3. Click the Flowershow button in the sidebar and **select the notes to publish** — and that's it!

You can also use the Flowershow commands in the command palette to publish.

## If your site already syncs from GitHub

A site has one source of content. If the site is connected to a GitHub repository in the dashboard, the repository is the source. Each push to the repository replaces the site's files with the repository's files, so notes you published from the Obsidian plugin are overwritten, and notes that are not in the repository are removed. The plugin does not write to GitHub.

Pick one of these two ways to publish the site:

- **Keep GitHub as the source.** Edit your notes in Obsidian and push them to the repository with a plugin that commits to GitHub, such as [Obsidian Git](https://github.com/Vinzent03/obsidian-git) or [Enveloppe](/docs/guides/publish-vault-with-enveloppe). Don't use the Flowershow plugin for this site.
- **Publish from Obsidian only.** In the dashboard, open the site's **Settings** and click **Disconnect** under **GitHub Integration**. Your published files stay on the site. Copy any `config.json`, `custom.css` or other files that exist only in the repository into your vault, because the plugin's **Publish all** unpublishes files that aren't in the vault.

Flowershow refuses to publish to a site that syncs from GitHub unless you confirm, so changes aren't lost without warning:

- **Obsidian plugin:** from version 4.3, the plugin asks you to confirm (**Publish anyway**) before it publishes to such a site. Older versions show an error that names the repository; update the plugin to get the confirm option.
- **Flowershow CLI:** `fl` shows the same error. Run it again with `--overwrite-github-sync` to publish anyway (see [[cli#sites-that-sync-from-github|the CLI docs]]).
- **Claude, ChatGPT and other AI chats:** your AI tells you the site syncs from GitHub and publishes only if you say yes.

Publishing anyway is fine for a quick fix you'll also commit to the repository, but the next push still replaces it.

## Conclusion

Congratulations! Your Obsidian Vault is now published with Flowershow. 💐
