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

`llms.txt` is not generated for protected sites. `robots.txt` on a protected site says `Disallow: /`, so well-behaved search engines will not index it, and protected sites are left out of the Flowershow sitemap. The site's name is visible on the password prompt and in link previews; its description and content are not.

Your site's logo and favicon stay public, because browsers fetch them without the password.

## Limits

- Files that someone fetched while your site was public can stay cached in their browser, a proxy or Flowershow's image cache for up to an hour (up to a year for some files) after you turn protection on. Only files fetched before the switch are affected.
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
