---
title: Getting Started — Paste or Drag and Drop
description: Paste your text or drop your files and get a live site instantly — no account required.
---

## Without an account (quick try)

1. Go to [flowershow.app/dragndrop](https://flowershow.app/dragndrop)
2. Paste or type your Markdown (plain text works too) and click **Publish**
3. Your page goes live in a few seconds — copy the link and share it

No text to hand? Click **Try an example** to fill the box.

To publish files instead, drop up to **5 files** on the box, or click **Or drop files here** to choose them. At least one must be a page: `.md`, `.mdx`, `.docx` or `.pdf`.

The site stays live for **7 days**. You can publish up to 10 sites an hour from one network without an account.

### Keep your site permanently

After publishing, click **Save to keep permanently** and create a free account, or sign in. The site moves to your account and the 7-day limit is lifted.

---

## From the dashboard (signed in)

### Paste a page

Open a site that already has content and click **Paste a page** at the top. Paste your text, check the page name, and click **Publish**. The name comes from the first heading until you change it, and sets the address: "About us" is published at `/about-us`.

- If your site already has a page at that address, you are asked to choose another name.
- Text with a `permalink` or `publish: false` at the top is refused. Remove that line first.
- The button is hidden on sites that [[publish-github-repo|sync from GitHub]], because the next sync would remove the page.

### Import files

On a new site's welcome screen, choose **Import files** to upload a folder of up to **1,000 files** (`.md`, `.mdx`, `.html`, plus images and other assets), or **Paste Markdown** to start with a pasted home page.

Folder structure is preserved: files dropped in a subdirectory appear at the matching URL path.
