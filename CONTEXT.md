# Flowershow

Flowershow is a multitenant platform that turns markdown files into published websites. Users publish content through multiple channels; the platform tracks, serves, and updates that content on their behalf.

## Language

### Routing and URLs

**URL Slug**:
The URL path derived from a Page File's vault path. Always has a leading `/`. Spaces are encoded as `+` (not `%20`) — matching Obsidian Publish convention for readability. Stored in `blob.appPath`. The middleware normalises `+` → `%20` before Next.js routing; the page component prepends `/` to `params.slug` and reverses `%20` → `+` for DB lookups.
_Avoid_: URL path, encoded path, app path (appPath is the DB column name, not the concept)

**Page File**:
A vault file that the app renders inside the site layout. Current types: `.md`, `.mdx`, `.canvas`, plus Converted Documents (`.docx`), whose Blob is the Word file itself while the page is rendered from its Derived Content. Page files produce a URL slug (the file path with extension stripped and index/README normalised to `/`).
_Avoid_: Markdown file (canvas is not markdown), renderable file

**Converted Document**:
A vault file in a convertible format (currently `.docx`) that Flowershow turns into a page at publish time. The Word file stays the Page File and stays downloadable at its own `.docx` URL; the page is rendered from its Derived Content. If a `.md` or `.mdx` Page File has the same URL, it wins. Links that name the `.docx` explicitly stay downloads.
_Avoid_: Word page, imported document, docx page

**Derived Content**:
Markdown and images generated from a Converted Document, stored under `{siteId}/main/derived/{path}/{sha}/` outside the vault, keyed by the sha of the source file and served publicly under `/_derived/`. Never part of the vault, never synced back, and replaced or deleted with its source. `_derived/` is a reserved top-level folder name.
_Avoid_: Generated file, sibling markdown, cache

**Raw Asset**:
Any vault file that is not a Page File (e.g. `.html`, `.jpg`, `.pdf`, everything else). A `.docx` is both a Page File (via conversion) and a downloadable raw file at its own URL. Raw assets are served directly via `/api/raw/...` and produce a full absolute URL, not a slug.
_Avoid_: Asset (overloaded with the Blob term above), media file

### Sites and Content

**Site**:
A published website on Flowershow, owned by one user (its owner) and optionally helped by admins and editors (site members). May be backed by a GitHub repository (webhook-driven) or fed by direct file uploads from the CLI, Obsidian plugin, or dashboard.
_Avoid_: Project, blog, workspace

**Site Member (Admin / Editor / Commenter / Viewer)**:
A person the owner or an admin of a Site has invited by email, stored as a `SiteMember` row (the owner never has one) with a role on a ladder: viewer < commenter < editor < admin (< owner). Sites on a paid plan only (Premium today); when Premium lapses the membership stays but the member's role is `lapsed` (no access) until the owner renews. **Admin**: everything an editor can, plus settings (except custom domain and root directory), Who can read, members (invite in any role up to admin, change roles and remove members below admin, see emails) and analytics; cannot act on other admins, the owner or their own role (can leave). **Editor**: publish (CLI, MCP, REST, dashboard) and moderate annotations; no settings, members or analytics. **Commenter**: read, and create, reply to and resolve annotations under their account name. **Viewer**: read. Readers (viewer, commenter) have no dashboard pages for the Site (its card opens the Site) and are left out of REST and MCP site lists. A member of any role reads a restricted Site (password or members-only) by signing in, no password needed. Owner-only: custom domain, root directory, renaming, the GitHub connection, billing, deleting the Site, changing or removing admins. See ADR-0016.
_Avoid_: collaborator, contributor, reader (as a role name; it is the pair viewer + commenter)

**Who can read (`PrivacyMode`)**:
The Site setting that decides what people who are *not* Site Members may do; it adds to the member list and never replaces it, and nobody ever needs both a password and an invite. Shown as **Everyone else** on the dashboard's Access tab, under the people, with three values: **Can read** (`PUBLIC`), **Can read with a password** (`PASSWORD`: visitors enter the site password, members sign in), **Can't read** (`MEMBERS`: only members sign in; no password exists). `PASSWORD` and `MEMBERS` are the two **restricted** modes (`isRestricted`): both gate pages, files, images and search, write the `_restricted/<siteId>` marker on the bucket, withhold details on the sign-in page, and need Premium to set (switching back to `PUBLIC` never does). `MEMBERS` also turns Giscus comments off and limits annotations to commenters and above. Set through `site.setReadAccess` (owner or admin). See ADR-0008, ADR-0016, ADR-0018.
_Avoid_: password protection (that is one mode, not the control), privacy setting, visibility

**Site Name**:
The human-facing label of a Site, stored raw in `blob`-adjacent column `Site.projectName` exactly as the user typed it (e.g. `"My Notes"`). Also the key used to look a Site up by name (`GET /api/sites/{username}/{projectname}`, CLI, Obsidian plugin) — matched **exactly and case-sensitively**, never slugified. Unique per user (exact), enforced by a DB unique index on `(userId, projectName)`. Validated only enough to guarantee a derivable, URL-safe Subdomain: at least one alphanumeric character, no `/` or control characters, bounded length. Passing the wrong casing/characters is a caller error → 404. See ADR-0011.
_Avoid_: Project name (that's the DB column, not the concept), slug, title (Site Title is a separate config field)

**Subdomain**:
The stable web address of a Site, `{subdomain}.flowershow.me`, and the only slugified name value. Derived once via `sanitizeSubdomain(`{name}-{username}`)` at creation and **frozen** thereafter — renaming a Site never changes its URL. Globally unique (`Site.subdomain @unique`); collision resolution (the `-N` suffix) lives here, not on the Site Name. `sanitizeSubdomain` is the single source of truth for the slug transform; there is no `sanitizeProjectName`. See ADR-0011.
_Avoid_: Slug, domain (Custom Domain is a separate field), host

**Blob**:
A single tracked file within a site, always reflecting its current state (path, SHA, processing status). Not a version snapshot — mutated in place on each publish.
_Avoid_: File record, asset

### Appearance

**Theme**:
A curated CSS file that changes a site's visual appearance by overriding CSS custom properties and, optionally, specific semantic class names. Themes stack on top of `default-theme.css` and beneath any user custom CSS. Managed by Flowershow; users select a theme from the dashboard.
_Avoid_: Skin, style, template, stylesheet

### Publishing

**Publish**:
A single end-to-end publishing event for a site. Records when it started (`startedAt`) and when it finished (`completedAt`). A Publish with `completedAt IS NULL` is in progress.
_Avoid_: Sync, sync run, deployment, deploy

**PublishFile**:
A per-file record within a Publish, tracking the outcome of one file operation (upsert or delete). Created upfront for all files before any work begins; status starts as `uploading` for files to be uploaded, or a terminal status for files already deleted. Terminal statuses: `success`, `error`, `expired`, `canceled`.
_Avoid_: File record, publish item

**Publish Source**:
The channel that triggered a publish. Canonical values: `github_webhook`, `cli`, `obsidian_plugin`, `dashboard_upload`.
_Avoid_: Sync source, publish method, trigger type, client type

**Publish Status**:
The user-facing state of a site, derived at read time from the latest Publish and its PublishFile records. Never stored as a column. Values: `UNPUBLISHED` (no publishes yet), `PENDING` (latest Publish has no `completedAt`), `SUCCESS` (latest Publish completed, no errors), `ERROR` (latest Publish completed with errors).
_Avoid_: Sync status, site status, deployment status

### Links and Graph

**Link**:
A directional connection from one Page File to another within the same site, extracted during publish. Stored in a dedicated `Link` table as `(sourceBlobId, targetPath, targetBlobId?, linkType)`. Three syntaxes are captured: wiki links (`[[Page]]`), embeds (`![[Page]]`), and internal CommonMark links (`[text](path)`). External URLs, anchors, and raw asset links are excluded. The `remark-wiki-link` parser already distinguishes `wikilink` and `embed` node types.
_Avoid_: Edge, connection, reference

**Backlink**:
A Link viewed from the perspective of its target — the set of pages that link *to* the current page. Derived by querying `Link WHERE targetBlobId = X`.
_Avoid_: Incoming link, reverse link

**Link Resolution**:
The post-publish step (run in the PublishFinalizerWorkflow) that walks all unresolved Links for a site, matches `targetPath` against current Blob records, and fills in `targetBlobId`. Also cleans up Links whose source or target Blob was deleted.
_Avoid_: Link indexing, link building

### Annotations

**Annotation**:
A note a visitor leaves on a selected passage of a published Markdown page, with no account. Stored in the `Annotation` table against `(siteId, path)`, where `path` is the Page File's vault path, with a W3C TextQuote selector (the exact text plus up to 32 characters before and after), a TextPosition (start/end offsets in the rendered text of the page body), and the page's Blob sha at the time. Status is `open` or `resolved`. Turned on per site (`annotations` in site config); site-level off is final, and a page can opt out with `annotations: false` in frontmatter. Visible to everyone who can view the page; anyone who can comment on the page can resolve one or reply, and only the site owner or an editor can delete one. On the page, an annotation whose quote can't be found is **outdated** (still open, just labelled); elsewhere, "page edited since note" means the page's Blob sha changed after the note.
_Avoid_: Comment (that is Giscus), highlight, review

### Tags

**Tag**:
A label attached to a Page File for grouping and navigation. Declared either in frontmatter (`tags`/`tag`) or written inline in the body as `#tag`. A page's tag set is the **union** of both sources, de-duplicated by case-folded identity with the first-seen casing preserved for display. Extracted at publish time and stored in the `Tag` table. See ADR-0012.
_Avoid_: Label, keyword, category, topic

**Frontmatter Tag**:
A Tag declared under the `tags` or `tag` key in YAML frontmatter. Accepts a YAML list (`[a, b]`), a single string, or a whitespace/comma-separated string; a leading `#` is stripped. Rendered as a pill row in the page header.
_Avoid_: Property tag, metadata tag

**Inline Tag**:
A Tag written in the body as `#tag`, following Obsidian grammar: preceded by start-of-line or whitespace, characters `[A-Za-z0-9_/-]`, at least one non-numeric character, and never inside code, link URLs, or a `# ` heading. Rendered as a pill in place, where it appears in the prose.
_Avoid_: Hashtag, body tag

**Nested Tag**:
A hierarchical Tag using `/` as a separator (e.g. `book/fiction`). Matching a parent Tag includes its descendants — `hasTag("book")` and the `/tags/book` page both surface `book/fiction` (existing `tagMatches` semantics).
_Avoid_: Subtag, child tag, hierarchical tag

**Tag Page**:
A virtual page at `/tags/{tag}` listing every Page File carrying that Tag (including Nested Tag descendants); `/tags` is the Tag index listing all tags with counts. Not backed by a Blob — rendered as a fallback before the 404, so real content at those paths always wins (collision rule: user content wins).
_Avoid_: Tag archive, tag listing, tag route

## Example dialogue

> **Dev**: A user says their site shows PENDING even though the publish finished an hour ago.
>
> **Domain expert**: What was the publish source — GitHub webhook or a direct upload?
>
> **Dev**: GitHub webhook. The publish completed but the UI is still showing PENDING.
>
> **Domain expert**: Check whether `completedAt` is set on the Publish record. If it is, the UI is reading stale data — Publish Status is derived at read time from `completedAt` and the PublishFile rows, so if those are right it's a frontend cache issue.
>
> **Dev**: Right. Previously we derived status from blob states and a live GitHub API call, which caused flicker. Now we check `completedAt` directly.
>
> **Domain expert**: Good. `completedAt IS NOT NULL` is the definitive signal that a publish finished. Nothing more authoritative than that.
