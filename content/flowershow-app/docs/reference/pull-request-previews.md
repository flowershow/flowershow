---
title: Preview pull requests
description: Publish each GitHub pull request to its own address, so you can read the change as a page before you merge it.
---

> [!note]
> Pull request previews need Premium. See [pricing](/pricing).

When someone opens a pull request, Flowershow publishes that version of your site to its own address and posts the link on the pull request. Your live site doesn't change until you merge.

## Turn it on

You need a site that syncs [[from-github|from GitHub]], and you need to be its owner. You also need to be able to push to the repository, from the GitHub account you use to sign in to Flowershow. If you sign in with Google or an email link, sign in with GitHub once first, using a GitHub account with the same email address.

1. In your [Flowershow dashboard](https://cloud.flowershow.app), open the site's **Settings** and find the GitHub connection.
2. Tick **Preview pull requests**.
3. If you see **Approve it on GitHub**, click it and accept the new permission. Flowershow needs it to read pull requests and comment on them. In a GitHub organization, an owner has to do this. Your site keeps syncing while you wait.

Pull requests that are already open get a preview at their next push. If you disconnect or reconnect the repository, previews turn off, so tick the box again. Changing the root directory ends the open previews; each comes back at its next push.

## What you'll see

A few moments after you open a pull request, a comment appears on it:

> **Flowershow preview is ready**
>
> **Open the preview** · built from `3f9c1ab`
>
> Pages changed in this pull request:
>
> - `policies/parental-leave.md`

The same comment is updated each time you push. The preview goes away when the pull request closes, or after 30 days without a push. Reopen the pull request to bring it back.

## Who can read a preview

**Anyone with the link**, even if your repository is private. The address ends in a random code, isn't listed anywhere, and search engines are told not to index it. But anyone who can push a branch to your repository can publish a preview, so leave this off if your drafts must stay private.

For the same reason, previews are only for sites that everyone can read. If you close the site with a [[password-protection|password]] or make it [[private-sites|private]], its previews go away.

## Which pull requests get one

A pull request gets a preview if it:

- merges into the branch your site publishes,
- changes a file your site publishes (inside your root directory, and not [[content-filtering|excluded]]),
- comes from a branch in the same repository, not from a fork,
- wasn't opened by Dependabot or Renovate.

A site can have 10 open previews at a time, each up to 5,000 files or 1 GB. They don't count towards your sites or storage.

## What's different in a preview

A preview shows the branch as it is, not the result of merging it. Page comments, annotations, analytics and "Edit this page" links are off.
