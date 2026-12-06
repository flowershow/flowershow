import {
  encodeSlug,
  filePathToSlug,
  PAGE_FILE_EXTENSIONS,
} from './file-path-to-slug';

/** Extensions converted to Markdown on upload (stored under a derived prefix). */
export const CONVERTIBLE_EXTENSIONS: ReadonlySet<string> = new Set(['docx']);

/** Extensions that render as pages; for Prisma `extension: { in: ... }`. */
export const MARKDOWN_LIKE_EXTENSIONS: readonly string[] = [
  'md',
  'mdx',
  'docx',
];

/** Extensions that render as a page of their own (the file is the page). */
export const FILE_PAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'pdf',
  'csv',
  'tsv',
]);

/** All extensions that render as pages; for Prisma `extension: { in: ... }`. */
export const PAGE_EXTENSIONS: readonly string[] = [
  ...MARKDOWN_LIKE_EXTENSIONS,
  ...FILE_PAGE_EXTENSIONS,
];

const PAGE_RANK: Readonly<Record<string, number>> = {
  md: 0,
  mdx: 0,
  canvas: 0,
  docx: 1,
  pdf: 2,
  csv: 3,
  tsv: 4,
};

const DERIVED_URL_PREFIX = '_derived';

function extOf(path: string): string {
  const lastDot = path.lastIndexOf('.');
  const lastSlash = path.lastIndexOf('/');
  return lastDot > lastSlash ? path.slice(lastDot + 1).toLowerCase() : '';
}

export function isConvertiblePath(path: string): boolean {
  return CONVERTIBLE_EXTENSIONS.has(extOf(path));
}

export function isFilePagePath(path: string): boolean {
  return FILE_PAGE_EXTENSIONS.has(extOf(path));
}

/**
 * Precedence when several files claim the same slug: lower wins.
 * Non-page files rank Infinity.
 */
export function pageRank(path: string): number {
  return PAGE_RANK[extOf(path)] ?? Infinity;
}

export function isMarkdownLikePage(path: string): boolean {
  return MARKDOWN_LIKE_EXTENSIONS.includes(extOf(path));
}

/** Derived prefix, relative to `{siteId}/main/`. */
export function derivedPrefix(path: string): string {
  return `derived/${path}/`;
}

export function derivedMarkdownKey(
  siteId: string,
  path: string,
  sha: string,
): string {
  return `${siteId}/main/${derivedPrefix(path)}${sha}/index.md`;
}

export function derivedAssetKey(
  siteId: string,
  path: string,
  sha: string,
  name: string,
): string {
  return `${siteId}/main/${derivedPrefix(path)}${sha}/${name}`;
}

export function derivedAssetUrlPath(
  path: string,
  sha: string,
  name: string,
): string {
  const encodedPath = path
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
  return `/${DERIVED_URL_PREFIX}/${encodedPath}/${sha}/${name}`;
}

/**
 * Map a decoded `_derived/...` request path to its R2 key suffix
 * (`derived/{path}/{sha}/{name}`), or null if invalid.
 */
export function parseDerivedUrlPath(urlPath: string): string | null {
  const trimmed = urlPath.startsWith('/') ? urlPath.slice(1) : urlPath;
  const segments = trimmed.split('/');
  if (segments[0] !== DERIVED_URL_PREFIX) return null;
  const rest = segments.slice(1);
  if (rest.length === 0) return null;
  if (rest.some((s) => s === '' || s === '.' || s === '..')) return null;
  return `derived/${rest.join('/')}`;
}

/** Page slug for page, convertible or file-page files; null for anything else. */
export function pageSlugFromPath(path: string): string | null {
  const ext = extOf(path);
  if (PAGE_FILE_EXTENSIONS.has(ext)) {
    return encodeSlug(filePathToSlug(path));
  }
  if (CONVERTIBLE_EXTENSIONS.has(ext)) {
    // Treat like a markdown page: strip the extension, then apply the usual
    // index/README folder-index rule. filePathToSlug itself is left unchanged.
    const stripped = path.slice(0, path.length - ext.length - 1);
    return encodeSlug(filePathToSlug(`${stripped}.md`));
  }
  if (FILE_PAGE_EXTENSIONS.has(ext)) {
    // The file is the page: only the extension is stripped (no index/README rule).
    const stripped = path.slice(0, path.length - ext.length - 1);
    return encodeSlug(`/${stripped.replace(/^\/+/, '')}`);
  }
  return null;
}

/**
 * Path to append to a new site's URL so it opens on a page. A site made only
 * of file pages (a lone PDF) has no home page, so the link goes to the first
 * file page. Returns '' when any Markdown, Word or HTML page is present (they
 * can serve the home page) or when there is no file page.
 */
export function onlyFilePageSlug(paths: string[]): string {
  if (paths.some((p) => /\.(md|mdx|docx|html)$/i.test(p))) return '';
  const first = paths.find(isFilePagePath);
  return (first && pageSlugFromPath(first)) || '';
}
