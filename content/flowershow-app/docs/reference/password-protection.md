---
title: Password protection
description: Restrict access to your site with a password.
---

> [!note]
> Password protection is a premium feature. See [pricing](/pricing) for details.

Password protection lets you restrict access to your entire site with a single password. Visitors must enter the password before viewing any page. To give each reader their own sign-in instead of one shared password, see [[private-sites|Share a site with only the people you invite]].

## Set a password

1. Go to your [Flowershow dashboard](https://cloud.flowershow.app) and open your site
2. Open the **Access** tab and find **Everyone else**
3. Choose **Can read with a password** and set a password
4. Click **Save Changes**

People you haven't invited then see a page with two ways in: **I have the password** and **I've been invited**. After entering the password they can browse freely. To change the password, enter a new one and click **Save Changes**; everyone has to enter the new one. To make the site public again, choose **Can read**. You can always do this, even if Premium has lapsed.

## Members sign in instead

People you've invited to the site in any role (viewer, commenter, editor or admin; see [[collaborators|Invite people to a site]]) don't need the password. Under **I've been invited**, they click **Sign in or sign up** and use the address they were invited with. Nobody needs both: the password or an invite is enough. The first time, and on a custom domain, Flowershow asks them to confirm with **Continue** (or **Accept and continue** for editors and admins).

![The sign-in page of a password-protected site, with two ways in side by side: I have the password, and I've been invited](/assets/sign-in-two-ways.webp)

## What is protected

With password protection on, visitors need the password for:

- pages, including the RSS feed and sitemap of your site
- files you published, such as PDFs, documents, video and audio
- images, both in your pages and at direct links
- search, which runs through your site, so results need the password too

`llms.txt` is not generated for protected sites. `robots.txt` on a protected site says `Disallow: /`, so well-behaved search engines will not index it, and protected sites are left out of the Flowershow sitemap. The sign-in page shows your site's name, and its logo only if the logo is an emoji; link previews show the name and the logo, never the description or content.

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

If you know who your readers are, [[private-sites|invite them]] instead: no password to pass around, and you can remove anyone at any time.

## Security notes

- Share passwords through secure channels
- Change passwords periodically, especially if shared widely
- Removing a member doesn't keep them out if they know the password. Change the password too
- This is access control, not encryption — not suitable for highly sensitive data
