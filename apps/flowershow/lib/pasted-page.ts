import { slug } from 'github-slugger';

/** The file a pasted home page is published as. */
export const HOME_PAGE_FILE = 'README.md';

/** Pasted text as a Markdown file, so it publishes exactly like a dropped one. */
export function pastedFile(text: string, path: string = HOME_PAGE_FILE): File {
  return new File([text], path, { type: 'text/markdown' });
}

const frontmatterOf = (markdown: string): string =>
  /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1] ?? '';

/**
 * Why this text can't become a live page, or null if it can. The publish
 * pipeline drops a page marked `publish: false` without an error.
 */
export function unpublishableReason(markdown: string): string | null {
  return /^publish:[ \t]*["']?false\b/im.test(frontmatterOf(markdown))
    ? 'This text has "publish: false" at the top, so it would not go live. Remove that line and publish again.'
    : null;
}

/** Whether the text sets its own address, which overrides the page name. */
export function hasPermalink(markdown: string): boolean {
  return /^["']?permalink["']?[ \t]*:/m.test(frontmatterOf(markdown));
}

/** Page name to suggest for pasted Markdown: its title or first `#` heading. */
export function suggestPageName(markdown: string): string {
  const title = /^title:[ \t]*["']?(.+?)["']?[ \t]*$/m.exec(
    frontmatterOf(markdown),
  );
  if (title?.[1]) return title[1];
  return /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(markdown)?.[1] ?? '';
}

const MAX_SLUG_LENGTH = 80;

/**
 * Names that are never an ordinary page: home page files, and addresses the
 * site builds itself (tag index, changelog and post listings).
 */
const RESERVED_SLUGS = new Set([
  'readme',
  'index',
  'tags',
  'changelog',
  'blog',
  'posts',
]);

/**
 * Address of a pasted page, without the leading slash, or null if the name
 * gives none or a reserved one.
 */
export function pageSlugFromName(name: string): string | null {
  const s = slug(name.trim())
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^[-_]+|-+$/g, '');
  return !s || RESERVED_SLUGS.has(s) ? null : s;
}
