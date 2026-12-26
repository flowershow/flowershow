---
title: Publishing a GitHub Repo with Markdown
date: 2025-06-04
updated: 2026-12-26
authors:
  - garance
  - rufuspollock
description: Learn how to publish your repository containing markdown files with Flowershow in 2 simple steps.
image: /assets/publish-gh-repo.jpeg
---

Hi everyone! In this short guide, we'll show you how to publish your existing markdown files in a GitHub repository quickly and easily using Flowershow. Let's get started!

https://www.youtube.com/watch?v=Pe1c737A3p0

## STEP 0: What You Need

Before we start, you'll need:
1. [GitHub account](https://github.com/)
2. A GitHub repository containing your markdown files

> [!tip] Why GitHub Account?
> 
> A GitHub account is essential for using Flowershow because:
> - It's used for secure authentication when logging into Flowershow
> - It stores your content with version control (track changes, revert if needed)
> - It automatically syncs your content updates to your website
> 
> If you don't have a GitHub account yet, you can create one here - https://github.com/. It's free and only takes a few seconds!


> [!tip] Don't have a repository yet?
> You can use our template repository to get started quickly! Just click [here to create a new repository from our template](https://github.com/new?template_owner=flowershow&template_name=flowershow-cloud-template). It comes with example content to help you understand how things work.

## STEP 1: Sign Up for Flowershow

1. Visit [Flowershow](https://cloud.flowershow.app/)
2. Log in using your **GitHub** account

> [!info] About GitHub Permissions
> When signing in with GitHub, you'll be asked to authorize Flowershow to access your repositories. This is necessary for Flowershow to read your content and set up the website.

## STEP 2: Publish Your Repository

1. In the Flowershow Cloud dashboard, click **New Site** and give your site a name
2. Select **Sync with GitHub**
3. Choose your repository and branch
4. Click **Save** — Flowershow will set up your site in a few moments
5. Once the site shows as "Synced", click **Visit** to preview your published site

> [!tip] Publishing Part of Your Repository
> If your repository contains both code and documentation (e.g., a software project), you can set a root directory to publish only the documentation. For example, if your docs are in a `/docs` folder, set that as the root directory and Flowershow will only publish content from there.

> [!info] About Auto-Sync
> By default, auto-sync is enabled for your website. This means when you push new changes to your GitHub repository, your website will automatically update to reflect those changes.

> [!info] Repository in a GitHub organization?
> Only an organization owner can install the Flowershow GitHub App on an organization. If you are a member but not an owner, GitHub sends your owner a request and Flowershow shows "Request sent". For now, members can't use an installation an owner made, so either the owner connects the repository from their own Flowershow account and [[collaborators|invites you as an editor]], or you publish it with the [[cli|Flowershow CLI]].

> [!warning] Publish to this site only through GitHub
> Each sync replaces the site's files with the repository's files, so anything published to the same site from the Obsidian plugin, the CLI or a chat would be overwritten or removed on the next push. Flowershow refuses those publishes unless you confirm. To edit in Obsidian, commit to the repository with a plugin such as [Obsidian Git](https://github.com/Vinzent03/obsidian-git) or [Enveloppe](/docs/guides/publish-vault-with-enveloppe). See [If your site already syncs from GitHub](/docs/guides/publish-obsidian-vault#if-your-site-already-syncs-from-github).

> [!warning] Getting a 404 Error?
> If you visit your site after it has finished syncing and see a 404 error, this usually means you don't have a top-level `README.md` or `index.md` file in your repository. You can learn more about fixing this issue in our [debugging guide](https://flowershow.app/blog/how-to-debug-404-pages).

## From the command line or API

Scripts and AI agents can create the site without the dashboard, using the [CLI](/docs/reference/cli) (`fl` 2.13.0 or later):

```bash
fl create --from-github octocat/app --branch main --root-dir docs --name app-docs --json
```

Only the repository is required. The output has `created`, and `site` with its `id`, `url`, `repository`, `branch` and `rootDir`.

The Flowershow GitHub App has to be able to read the repository, and only a person can allow that. If it isn't allowed yet, the command fails with `"code": "github_app_not_installed"` or `"github_repo_not_granted"` and an `installUrl`. Open that link, signed in to the same Flowershow account, and give the app access. Then run the same command again.

A private repository also needs `--publish-private` (`"publishPrivate": true` in the API), because the new site is public. On Premium you can [[private-sites|make the site private]] afterwards.

> [!warning] Keep your tokens safe
> A Flowershow token can create sites from every repository your GitHub App installation covers, private ones included. Give the app access only to the repositories you want to publish, and revoke tokens you no longer use.

The API is `POST https://cloud.flowershow.app/api/sites/github` with `{"repository": "octocat/app"}` and optionally `branch`, `rootDir` and `name`, and a token from [cloud.flowershow.app/tokens](https://cloud.flowershow.app/tokens) as `Authorization: Bearer fs_pat_…`. `GET /api/sites/id/{siteId}/status` says when the first sync is complete, and `GET /api/user/github-installations` lists the repositories you can use.

## Conclusion

Congratulations! Your markdown files are now published with Flowershow. 💐

Any changes you push to your repository will automatically be reflected on your published site. You can continue working with your content using your favorite markdown editor and version control workflow.

> [!tip] New to GitHub?
> If you're new to GitHub, check out these official guides to get started:
> - [Creating a new repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/quickstart-for-repositories)
> - [Uploading files to a repository](https://docs.github.com/en/repositories/working-with-files/managing-files/adding-files-to-a-repository)
> - [Creating new files in a repository](https://docs.github.com/en/repositories/working-with-files/managing-files/creating-new-files)
> - [Using GitHub Desktop app to work with your files locally and push changes to your repository](https://docs.github.com/en/desktop/overview/getting-started-with-github-desktop)
