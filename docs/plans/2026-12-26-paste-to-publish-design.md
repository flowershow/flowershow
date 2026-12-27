# Paste to publish: design

Date: 2026-12-26. Bead: `flowershow-mcrj`. GitHub: #1155.

![The page with text pasted](assets/2026-12-26-paste-to-publish.webp)

## Goal

Paste text into a box on Flowershow and get a live page, with no files and no account. Paste is the easy, primary way on the public page; drag and drop comes second.

**Done when:** a visitor to flowershow.app/dragndrop can paste Markdown, press Publish and get a live URL they can share and later save to an account; files still work there; and the owner or editor of an existing site can paste a new page from the dashboard.

## What exists

- **flowershow.app/dragndrop** takes up to 5 files. `POST /api/sites/publish-anon` creates a temporary site (7 days) and returns upload links. "Save to keep permanently" goes to `/claim`, which signs you in and moves the site to your account.
- **Paste Markdown modal** on a site's dashboard, but only on the welcome screen. It always writes `README.md`, so using it on a site with content would replace the home page.

## The page

```
              Paste markdown.
              Get a website.
   No account needed. No setup. Just paste and publish.

 ┌──────────────────────────────────────────────────────┐
 │ # My page                                            │
 │                                                      │
 │ Paste or type your Markdown here…                    │
 │                                                      │
 │                                                      │
 ├──────────────────────────────────────────────────────┤
 │ Try an example                           [ Publish ] │
 └──────────────────────────────────────────────────────┘
 ┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐
   ↑ Or drop files here: Markdown, Word or PDF, with images (up to 5)
 └ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘
```

- One screen, no tabs or modes. The file strip is a click target too, and files dropped on the text box also publish as files (otherwise the browser would open them).
- "Try an example" fills the empty box instead of downloading a file.
- After Publish: the existing dialog (live URL, copy, visit, save, publish another). If publishing fails, "Try again" returns to the box with the text still there. "Publish another" clears it. If the site was created but processing reports a problem (for example invalid frontmatter, which still publishes the page), the dialog shows the link with the problem, and keeps the text.
- The headline, the three steps, the FAQ and the nav label change from "drop" to "paste or drop". The URL stays `/dragndrop`, since it is linked from many places.

## Decisions

1. **Signed in or not, the public page behaves the same.** It always makes a temporary site, then "Save" claims it. For someone signed in, the claim page skips the login and saves the site in one click. This needs no new route and no site picker. Signed-in people who want a page on a particular site use the dashboard.
2. **Paste is a one-file publish.** The browser turns the text into a `README.md` file and sends it through the same code as dropped files, so limits, expiry, the anonymous-site safety headers, the abuse-report link and claiming all apply unchanged.
3. **The page now uses the same creation limits as the CLI.** `publish-anon` had its own in-memory limit and ignored the switch that turns anonymous publishing off. Since paste makes this page easier to use, it now creates sites through `createAnonSite()`, like the CLI: 10 sites an hour per network, counted in the database, and the switch applies. The page and the CLI share that count. Saving a site to an account takes it out of the count. The trade-off: the old limit was loose in practice, so a workshop on one network can now reach 10 in an hour. The error says to sign in, which has no such limit.
4. **Format: Markdown or plain text only.** HTML inside Markdown works as it does in a file. Whole HTML documents and rich text (keeping Google Docs formatting) are not in v1.
5. **No live preview in v1.** It was optional, and an accurate one means running the full page renderer. Publishing takes seconds, so the live page is the preview.
6. **No editing after publishing in v1.** Publishing again makes a new link.

## Existing sites

A **Paste a page** button in the site header, next to Visit, opens the existing modal with one more field, **Page name**. It fills in from the first heading until you change it, and the modal shows the resulting address (`/my-page`).

- It checks before replacing anything. Before uploading, the modal looks the address up; if it is taken, or the lookup fails, it stops and asks for another name. The welcome screen gets the same check for the home page, and points to **Paste a page** instead. The check runs in the browser, so two people pasting the same name within seconds could still collide. That is accepted for v1.
- Refused names: the home page (`readme`, `index`) and addresses the site builds itself (`tags`, `changelog`, `blog`, `posts`).
- Text with a `permalink` is refused, since that overrides the page name and could take over another page. Text with `publish: false` is refused here and on the public page, since it would never go live.
- Success is shown only when the site's latest publish has been processed, and errors are shown. If something else publishes to the site at the same moment, the dialog may report that publish instead; accepted for v1. Closing the dialog stays on the current tab, because editors can't open Settings.
- Hidden on sites that sync from GitHub, because the next sync would remove the page, and on sites with nothing published yet, which have the welcome screen.
- Access is enforced by the server as it is today: `POST /api/sites/id/:id/files` needs the publish role.

## Approaches considered

- **Merged paste box and file strip (chosen).** One obvious action, and files still visible.
- **Tabs, Paste | Files.** Hides files and adds a choice before doing anything.
- **A separate `/paste` page.** A second page to maintain, and the bead asks for one merged way in.

## Testing

- Unit: the box (publishes text as `README.md`, blank text can't publish, files dropped on it), the page name and address rules, the modal's refusal to overwrite, and the `publish-anon` route (limit, off switch, browser ID kept for claiming).
- Real thing: the PR's preview deployment where it allows; otherwise screenshots of the real components.

## Later

Live preview, edit and republish to the same link, HTML and rich-text paste, and a paste box on the front page (also asked for in #1155).

Known v1 gap: text without a heading or title gets "README" as its browser-tab title, as any untitled `README.md` does today.

## Review

Reviewed independently on 2026-12-26: approve with changes. All points about this feature are folded in above; renamed-by-redirect addresses are left out, since they can hide a new page but not replace one.
