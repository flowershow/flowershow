---
title: Share a site with only the people you invite
description: Make a Flowershow site private and invite readers by email. They sign in with their own account, and nobody else can open the site.
---

> [!tip] Using an AI assistant?
> Give it this page as Markdown: https://flowershow.app/docs/reference/private-sites.md. For all of Flowershow, point it at https://flowershow.app/llms.txt, or install the Flowershow skill: tell your agent "Install the Flowershow skill from https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md" (or see [[skills|Skills]]).

> [!note]
> Private sites need Premium. See [pricing](/pricing). There's no charge per person.

Make a site private so only the people you invite can open it. Each reader signs in with their own account, so there's no password to pass around, and you can remove anyone at any time.

## What you'll get

![The Everyone else setting on the Access tab, with three options: Can read, Can read with a password, and Can't read](/assets/access-everyone-else.webp)

Visitors who aren't signed in see "This site is private" and a **Sign in or sign up** button. The people you invite sign in and read the site as usual. You'll make the site private, invite readers, and tell them how to get in.

**You'll need:** a site on Premium and your readers' email addresses. **Time:** about 5 minutes.

## Step 1: Make the site private

In your [Flowershow dashboard](https://cloud.flowershow.app), open the site, open the **Access** tab, find **Everyone else**, choose **Can't read** and click **Save Changes**.

You should see "Access updated." Open the site in a private browser window: it shows "This site is private" with a **Sign in or sign up** button. A tab that already had the site open keeps what it loaded until it's reloaded.

Giscus comments are off while the site is private, because Giscus runs on GitHub, where it can't check who may read your site.

## Step 2: Invite your readers

Open the **Access** tab, enter the person's email address, choose a role and click **Invite**:

- **Viewer** reads every page and file, and can search the site.
- **Commenter** can also leave notes on your pages with [[annotations|annotations]], if you have them on. Notes show the commenter's account name.

You should see the address under pending invites. The person gets an email, "Ada invited you to view notes, a Flowershow site", with an **Accept invite** button that works for 14 days.

## Step 3: Tell your readers how to sign in

Readers click **Accept invite**, sign in with the address the invite was sent to (GitHub, Google or an email link; no GitHub account needed), click **Accept** and land on the site. There they click **Sign in or sign up**.

If the site is on a custom domain, Flowershow then asks "Continue to your-site.example.com?". They click **Continue** and the site opens.

You should see the person in the members list on the **Access** tab.

Readers can also skip the email: they go to the site, click **Sign in or sign up**, sign in with the invited address and click **Continue**. That accepts the invite. Someone you invited as an editor or admin clicks **Accept and continue** instead.

## What readers see in Flowershow

Viewers and commenters find the site in their dashboard under **Shared with me**, with an **Open site** button. They have no dashboard pages for it, and it doesn't appear in `fl list` or AI tools. For what every role can do, see [[collaborators#what-each-role-can-do|What each role can do]].

## Remove a reader or make the site public again

To remove someone, open the **Access** tab and click **Remove**. They lose access on their next page load. Readers can't leave a site themselves, so they ask you or an admin to remove them.

To make the site public again, set **Everyone else** to **Can read**. You can always do this, even if Premium has lapsed. Notes people left while the site was private stay on their pages, under their account names.

## If Premium lapses

The site stays private, and only you can read it until you renew. Your readers see "This site's Premium has lapsed, so only its owner can read it right now." Memberships are kept, so nobody needs inviting again.

## What is protected

A private site protects the same things as a password-protected one: pages, files, images, search, the RSS feed and sitemap. See [[password-protection#what-is-protected|What is protected]].

## Limits

- Up to 50 members and 20 pending invites per site.
- Images and files fetched while your site was public can stay in caches for up to an hour after you make it private.
- Video, audio and files over 20 MB are served through a storage link that works for 5 minutes. A link handed out in that time still works after you remove someone.
- A site published from a public GitHub repository is still public on GitHub. The **Access** tab only controls the copy on Flowershow.

## Troubleshooting

- **A reader sees "You're signed in, but this account doesn't have access to this site. Ask the person who runs it."** → They're signed in with an address you didn't invite. They click **Use a different account** and sign in with the invited address, or you invite the address they use.
- **The invite link has expired** → Click **Revoke** next to the pending invite on the **Access** tab and invite the same address again.
- **A reader sees "Ask for commenter access"** → They're a viewer. Change their role to **Commenter** on the **Access** tab.
- **"This site already has 50 members"** → Remove someone before inviting more.
- **The invite form says "Inviting people needs Premium"** → Put the site on Premium, then invite again.

## Next steps

- [[collaborators|Invite people to a site]]: editors and admins who publish and help run the site
- [[password-protection|Password protection]]: one password for every visitor instead of invites
- [[annotations|Annotations]]: turn on notes for commenters, and read them with `fl annotations pull`
