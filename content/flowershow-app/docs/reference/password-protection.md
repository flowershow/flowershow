---
title: Password protection
description: Restrict access to your site with a password.
---

> [!note]
> Password protection is a premium feature. See [pricing](/pricing) for details.

Password protection lets you restrict access to your entire site with a single password. Visitors must enter the password before viewing any page.

## Setup

1. Go to your [Flowershow dashboard](https://cloud.flowershow.app)
2. Open your site settings
3. Enable password protection
4. Set your password
5. Save

Once enabled, visitors see a password prompt before accessing your site. After entering the correct password, they can browse freely.

## What is protected

With password protection on, visitors need the password for:

- pages, including the RSS feed and sitemap of your site
- files you published, such as PDFs, documents, video and audio
- images, both in your pages and at direct links
- search, which runs through your site, so results need the password too

`llms.txt` is not generated for protected sites. `robots.txt` on a protected site says `Disallow: /`, so well-behaved search engines will not index it, and protected sites are left out of the Flowershow sitemap. The password prompt shows your site's name but not its logo; link previews show the name and the logo, never the description or content.

Logos, favicons and social images you upload in the dashboard stay public: anyone with their link can open them. A logo or favicon that is a file in your site needs the password like any other file.

## Limits

- Images and files fetched while your site was public can stay in browser, proxy and Flowershow image caches for up to an hour after you turn protection on, and anyone who knows an image's address can load it from that cache during that hour.
- The file domain blocks everything for a protected site except its `assets/` (logo and favicon).
- For about a minute after you turn protection on, someone who already knows your site's file links can still open files through Flowershow's storage address.
- Video, audio and files over 20 MB are served, after the password check, through a storage link that works for 5 minutes for anyone it is shared with.
- Pages that search engines crawled while your site was public stay in their results until they recrawl.
- A site published from a public GitHub repository is still public on GitHub. Password protection only controls the copy on Flowershow.

## Use cases

- Share work-in-progress with reviewers
- Internal documentation for your team
- Private knowledge bases
- Testing before going public

## Security notes

- Share passwords through secure channels
- Change passwords periodically, especially if shared widely
- This is access control, not encryption — not suitable for highly sensitive data
