---
title: Invite people to a site
description: Invite people by email as viewers or commenters who read your Flowershow site, or as editors or admins who publish to it and help run it, while you stay in charge of billing, the domain and ownership.
---

> [!tip] Using an AI assistant?
> Give it this page as Markdown: https://flowershow.app/docs/reference/collaborators.md. For all of Flowershow, point it at https://flowershow.app/llms.txt, or install the Flowershow skill: tell your agent "Install the Flowershow skill from https://raw.githubusercontent.com/flowershow/skills/main/SKILL.md" (or see [[skills|Skills]]).

> [!note]
> Sharing a site needs it to be on Premium. There's no charge per person.

Share a site with other people, each using their own account, so nobody has to share a login or a password. Once someone accepts your invite, the site appears in their dashboard under **Shared with me**. Viewers and commenters read the site (and commenters leave notes); editors publish to it with `fl`; admins also change its settings. You stay the site's only owner.

## Invite someone

1. Go to your [Flowershow dashboard](https://cloud.flowershow.app) and open your site
2. Open the **Access** tab
3. Enter the person's email address, choose a role (**Viewer**, **Commenter**, **Editor** or **Admin**) and click **Invite**

![The Access tab: an email field, a role picker listing Viewer, Commenter, Editor and Admin, and the Invite button](/assets/access-people.webp)

They get an email that says what the role lets them do, such as "Ada invited you to view notes, a Flowershow site", with a link to accept. The link lasts 14 days. To send a new one, click **Revoke** next to the pending invite and invite the same address again.

A site can have up to 50 members and 20 pending invites.

## Accept an invite

Open the link in the email and sign in with the address the invite was sent to. An email sign-in link works, so you don't need a GitHub account. Then click **Accept**. Editors and admins land in the dashboard; viewers and commenters land on the site, where they click **Sign in or sign up**.

You can also skip the link: go to the site, click **Sign in or sign up** and sign in with the invited address. Viewers and commenters click **Continue**, which accepts the invite. Editors and admins see "You'll join … as an editor" and click **Accept and continue**.

Signing in creates a free Flowershow account if you don't have one. If you only came to read, that's all it's for: you don't have to publish anything, and you don't join our mailing list. If you'd like a site of your own later, create one from your dashboard with the same account.

Your account's email must match the invite and be verified. If you're signed in as someone else, or your address isn't verified yet, the page shows a **Sign in with** button for the invited address, which emails you a sign-in link. You can't accept as a different account, so a forwarded invite gives nobody else access. If you already use Flowershow with a different email, ask the owner to invite that email instead. Signing in with an address that has no account creates a new, separate account, and the site is shared with that one.

If your account already has that address, verified, the invite also appears on your dashboard with an **Accept** button.

## What each role can do

| Action | Owner | Admin | Editor | Commenter | Viewer |
| --- | --- | --- | --- | --- | --- |
| Read a password-protected or private site without the password | Yes | Yes | Yes | Yes | Yes |
| Leave, reply to and resolve annotations on a private site | Yes | Yes | Yes | Yes | No |
| Publish to the site (`fl`, your AI, REST, dashboard) | Yes | Yes | Yes | No | No |
| See publish history | Yes | Yes | Yes | No | No |
| Moderate annotations | Yes | Yes | Yes | No | No |
| Change dashboard settings (search, comments, branding) | Yes | Yes | No | No | No |
| Change what **Everyone else** can do (open, password, closed) | Yes | Yes | No | No | No |
| See analytics | Yes | Yes | No | No | No |
| See members and their emails | Yes | Yes | No | No | No |
| Invite people in any role | Yes | Yes | No | No | No |
| Change the role of, or remove, viewers, commenters and editors | Yes | Yes | No | No | No |
| Change the role of, or remove, admins | Yes | No | No | No | No |
| Leave the site | n/a | Yes | Yes | No | No |
| Custom domain | Yes | No | No | No | No |
| Root directory | Yes | No | No | No | No |
| Rename the site | Yes | No | No | No | No |
| Connect or disconnect GitHub | Yes | No | No | No | No |
| Billing | Yes | No | No | No | No |
| Delete the site | Yes | No | No | No | No |

An admin can't act on other admins, the owner or their own role. They can leave the site.

Viewers and commenters have no dashboard pages for the site: it shows under **Shared with me** with an **Open site** button, and it doesn't appear in `fl list` or AI tools. On a public site a viewer or commenter role changes nothing a visitor can't already do; on a password-protected site it lets them in without the password, and on a private site it's what lets them in at all.

Editors can't change settings in the dashboard or with `fl settings`, but editors and admins can both publish a `config.json`, which carries custom head code, analytics and annotation settings, and head code runs scripts for every visitor. Invite only people you trust.

## Choose a role

Pick the role when you invite someone. To change it later, use the role dropdown next to their name on the **Access** tab. Admins can invite in any role, including other admins, and change the role of anyone below admin. Only the owner can change or remove an admin.

- **Viewer**: reads the site.
- **Commenter**: reads the site and leaves notes with [[annotations|annotations]], under their account name.
- **Editor**: publishes to the site and moderates annotations.
- **Admin**: helps run the site: settings, access, people and analytics.

On a [[private-sites|private site]] the invite form starts at **Viewer**; otherwise at **Editor**.

## Existing editors

Editors invited before 6 December 2026 are now admins, so nobody lost access. To limit someone to publishing, change their role to **Editor** on the **Access** tab.

## Publish as an admin or editor

### From the terminal

Sharing needs the latest `fl`, so [update it](/docs/reference/cli#upgrade) first, then run `fl login` with the account that accepted the invite. `fl list` shows sites shared with you as `owner/name`, with `Role: editor` whether you are an admin or an editor.

**Publishing replaces the whole site.** Anything on the site that isn't in your folder is deleted, so start from a folder that has the site's current content. Then run:

```bash
fl --name owner/name --overwrite ./my-folder
```

`--overwrite` is required the first time. After that the folder is linked to the site, and `fl ./my-folder` is enough.

- A bare name only ever means your own site. `fl --name notes` never publishes to a site called `notes` that someone shared with you.
- Other commands that take a site name, such as `fl settings` and `fl annotations`, accept `owner/name` too. Editors are refused for settings changes (`fl settings`), which need an admin or the owner.
- `fl sync` doesn't support shared sites.

### From your AI

Connect Claude, ChatGPT or another AI app with the [Flowershow connector](/docs/agents/mcp) and sign in, or connect an MCP client with a [personal access token](/docs/agents/mcp#other-mcp-clients). Its `list-sites` tool then shows the sites shared with you, and your AI publishes to one by its `siteId`. Without signing in, the connector can't publish to shared sites.

### From Obsidian

The Obsidian plugin doesn't support shared sites yet. Use `fl` instead.

## Avoid overwriting each other

Publishing a folder with `fl` replaces the whole site: files that aren't in the folder are deleted from it. If two people publish from different folders, each publish overwrites the other's, with no warning and no merge.

Agree on one source for the site, such as a folder you all sync. The site's **History** tab shows who published each `fl` or AI run.

- **GitHub-connected sites:** being an admin or editor doesn't give access to the repository, so ask the owner for that separately. An admin or editor can still publish with `fl`, but the next push to the repository replaces what they published.
- **Your AI:** the connector changes only the files it sends, unless you ask it to replace the whole site.

## Leave a site or remove someone

- **To leave:** as an editor, click **Leave site** on the site's **History** tab. As an admin, click it on the **Access** tab. Viewers and commenters have no dashboard page for the site, so they ask the owner or an admin to remove them.
- **To remove someone:** open the **Access** tab and click **Remove**. Admins can remove viewers, commenters and editors, and only the owner can remove an admin.

On a password-protected site, someone you remove can still get in if they know the password, so change it too. Otherwise the person loses access at once, though a publish already running can finish, and a tab a reader already has open keeps what it loaded.

## If Premium lapses

Members in every role lose access until the owner renews. Memberships are kept, so nobody needs inviting again. On a private site, only the owner can read it meanwhile; see [[private-sites|Share a site with only the people you invite]].

While the site is lapsed, it shows greyed out under **Shared with me**, members can't open it or leave it from the dashboard, `fl` and your AI can't publish to it, and invites can't be sent or accepted. The owner can still remove members and revoke invites.

## Change the owner

A site has one owner, and you can't transfer ownership yourself yet. Write to [support@flowershow.app](mailto:support@flowershow.app) if you need to.

## Troubleshooting

- **"This invite was sent to …"** → You're signed in with a different account. Click the **Sign in with** button and use the email link.
- **"This looks like a temporary email address…"** → New accounts can't use throwaway email addresses. Ask the owner or an admin to invite your permanent address instead.
- **"This invite has expired."** → Ask the owner or an admin to invite you again.
- **"This invite is no longer valid. Ask for a new invite."** → The person who invited you lost access to the site, so the invite no longer counts. Ask the owner or an admin for a new one.
- **"This invite link is not valid. It may have been revoked."** → The invite was revoked, replaced, expired or already used. If the site is under **Shared with me**, you're already in. Otherwise ask the owner for a new invite.
- **The invite form is disabled and says "Inviting people needs Premium"** → Put the site on Premium, then invite again.
- **"That address already has a pending invite"** → Click **Revoke** next to it, then invite again.
- **`fl` says a site "is shared with you" and publishes nothing** → The folder isn't linked to that site. Check that you mean to replace its content, then add `--overwrite`.
- **A shared site is missing from `fl list`** → [Update `fl`](/docs/reference/cli#upgrade). If it's still missing, the site's Premium may have lapsed: ask the owner. Sites shared with you as a viewer or commenter never appear there; open them from your dashboard.
- **"This site already has 50 members"** → Remove someone on the **Access** tab before inviting more.

## Next steps

- [[private-sites|Share a site with only the people you invite]]: make a site private and invite its readers
- [Flowershow CLI](/docs/reference/cli): every `fl` command and flag
- [Flowershow connector](/docs/agents/mcp): publish from AI tools (shared sites need a personal access token)
- [[password-protection|Password protection]]: one password for every visitor
- [[annotations|Annotations]]: collect and moderate notes on your pages
