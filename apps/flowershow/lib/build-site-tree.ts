import type { Blob as DbBlob } from '@prisma/client';
import { PageMetadata } from '@/server/api/types';
import { encodeSlug, isDraft } from '@flowershow/core';

type Meta = PageMetadata | null;

export interface FileNode<M = Meta> {
  kind: 'file';
  label: string;
  name: string; // file name (e.g. "01-start-here.md")
  path: string; // full repo file path (e.g. "guide/quickstart/01-start-here.md")
  urlPath: string; // full URL path (e.g. "guide/quickstart/01-start-here")
  metadata: M;
}

export interface DirNode<M = Meta> {
  kind: 'dir';
  label: string;
  name: string; // dir name (e.g. "guide", "quickstart")
  path: string; // full repo dir path (e.g. "guide/quickstart")
  urlPath: string; // full URL path (e.g. "guide/quickstart"), or its folder note's
  children: Array<Node<M>>;
}

export type Node<M = Meta> = DirNode<M> | FileNode<M>;

export interface RootNode<M = Meta> {
  kind: 'root';
  label: 'root';
  path: null;
  children: Array<Node<M>>;
}

export type SiteTree<M = Meta> = RootNode<M>;

export const isDir = <M>(n: Node<M>): n is DirNode<M> => n.kind === 'dir';
export const isFile = <M>(n: Node<M>): n is FileNode<M> => n.kind === 'file';

/** Whether to open a folder on this page. Its URL may be its note's, in another case than its pages'. */
export const isUnderDir = <M>(pageUrl: string | null, dir: DirNode<M>) =>
  !!pageUrl &&
  (pageUrl.startsWith(dir.urlPath) ||
    pageUrl.startsWith(encodeSlug(`/${dir.path}`)));

export type SiteTreeSortOrder = 'path' | 'title';
type Grouping = 'dirs-first' | 'files-first' | 'none';

type BuildOptions = {
  orderBy?: SiteTreeSortOrder; // default: "path"
  group?: Grouping; // default: "dirs-first"
  caseInsensitive?: boolean; // default: true
  numeric?: boolean; // default: true
};

export function buildSiteTree(
  blobs: DbBlob[],
  options: BuildOptions = {},
): SiteTree {
  const {
    orderBy = 'path',
    group = 'dirs-first',
    caseInsensitive = true,
    numeric = true,
  } = options;

  const root: SiteTree = {
    kind: 'root',
    label: 'root',
    path: null,
    children: [],
  };

  // Find or create a dir under `parentPath`
  const getOrCreateDir = <M = Meta>(
    parent: RootNode<M> | DirNode<M>,
    name: string,
  ): DirNode<M> => {
    let node = parent.children.find(
      (n): n is DirNode<M> => isDir(n) && n.name === name,
    );
    if (!node) {
      const nodePath = parent.path ? `${parent.path}/${name}` : name;
      node = {
        kind: 'dir',
        label: toLabel(name),
        name,
        path: nodePath,
        urlPath: encodeSlug(`/${nodePath}`),
        children: [],
      };
      parent.children.push(node);
    }
    return node;
  };

  for (const blob of blobs) {
    const parts = blob.path.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let parent: RootNode | DirNode = root;
    // create dir nodes
    for (let i = 0; i < parts.length - 1; i++) {
      parent = getOrCreateDir(parent, parts[i]!);
    }

    // create file node (leaf)
    const filename = parts[parts.length - 1]!;
    const label = (blob.metadata as PageMetadata | null)?.title || filename;

    // Use permalink → appPath → fallback to path (for files like .html that
    // are served at their raw path URL and never receive an appPath).
    const rawPath = blob.permalink || blob.appPath;
    const urlPath = rawPath ?? encodeSlug(`/${parts.join('/')}`);

    parent.children.push({
      kind: 'file',
      label,
      name: filename,
      path: blob.path,
      urlPath,
      metadata: blob.metadata as PageMetadata | null,
    });
  }

  moveFolderNotesInPlace(root);
  labelDirsFromIndexPagesInPlace(root);
  sortTreeInPlace(root, { orderBy, group, caseInsensitive, numeric });

  return root;
}

const withoutMdExtension = (path: string) => path.replace(/\.(mdx|md)$/, '');

/** A Markdown page that isn't a draft and has no permalink elsewhere. */
const isNoteAtOwnPath = <M>(n: FileNode<M>) =>
  /\.(mdx|md)$/.test(n.name) &&
  n.urlPath === encodeSlug(`/${withoutMdExtension(n.path)}`) &&
  !isDraft(n.metadata as Meta);

/**
 * An Obsidian folder note (`x.md` beside `x/`) is served at the folder's URL,
 * so it is the folder's page, like an index/README: move it into the folder.
 * A note in another case (`blog.md` beside `Blog/`) is served at its own URL:
 * a folder without a page takes that note, and its URL. Not a draft, whose
 * title would become the folder's label.
 */
function moveFolderNotesInPlace<M>(parent: RootNode<M> | DirNode<M>) {
  const dirs = parent.children.filter(isDir);
  parent.children = parent.children.filter((n) => {
    const dir = isFile(n) && dirs.find((d) => d.urlPath === n.urlPath);
    if (dir) dir.children.push(n);
    return !dir;
  });
  // By path, so the result doesn't depend on the order of the files
  const byPath = (a: Node<M>, b: Node<M>) => (a.path < b.path ? -1 : 1);
  const notes = parent.children
    .filter(isFile)
    .filter(isNoteAtOwnPath)
    .sort(byPath);
  for (const dir of [...dirs].sort(byPath)) {
    if (dir.children.some((c) => isFile(c) && c.urlPath === dir.urlPath))
      continue;
    const i = notes.findIndex(
      (n) =>
        withoutMdExtension(n.name).toLowerCase() === dir.name.toLowerCase(),
    );
    if (i === -1) continue;
    const note = notes.splice(i, 1)[0]!;
    parent.children = parent.children.filter((n) => n !== note);
    dir.children.push(note);
    dir.urlPath = note.urlPath;
  }
  for (const dir of dirs) moveFolderNotesInPlace(dir);
}

/**
 * A folder with its own page (README/index, or a folder note) takes that
 * page's title as its label, so `0-intro/` with `title: Intro` shows "Intro".
 * A title that is only the file name (no frontmatter title or heading) is
 * ignored and the folder keeps its name.
 */
function labelDirsFromIndexPagesInPlace<M>(parent: RootNode<M> | DirNode<M>) {
  for (const dir of parent.children.filter(isDir)) {
    const page = dir.children.find(
      (c): c is FileNode<M> => isFile(c) && c.urlPath === dir.urlPath,
    );
    const title = (page?.metadata as { title?: unknown } | null)?.title;
    if (
      page &&
      typeof title === 'string' &&
      title.trim() &&
      title !== withoutMdExtension(page.name)
    ) {
      dir.label = title;
    }
    labelDirsFromIndexPagesInPlace(dir);
  }
}

function sortTreeInPlace<M>(
  parent: RootNode<M> | DirNode<M>,
  opts: Required<BuildOptions>,
) {
  parent.children.sort((a, b) => compareNodes(a, b, opts));
  for (const child of parent.children) {
    if (isDir(child)) sortTreeInPlace(child, opts);
  }
}

function compareNodes<M>(
  a: Node<M>,
  b: Node<M>,
  { orderBy, group, caseInsensitive, numeric }: Required<BuildOptions>,
) {
  // group dirs/files first if requested
  if (group !== 'none') {
    const aRank =
      group === 'dirs-first' ? (isDir(a) ? 0 : 1) : isFile(a) ? 0 : 1;
    const bRank =
      group === 'dirs-first' ? (isDir(b) ? 0 : 1) : isFile(b) ? 0 : 1;
    if (aRank !== bRank) return aRank - bRank;
  }

  // within same kind: compare by label|dir/file name
  const opts: Intl.CollatorOptions = {
    numeric,
    sensitivity: caseInsensitive ? 'base' : 'variant',
  };

  if (isFile(a) && isFile(b)) {
    const ka = orderBy === 'title' ? a.label : a.name;
    const kb = orderBy === 'title' ? b.label : b.name;
    const kaStr = String(ka ?? '');
    const kbStr = String(kb ?? '');
    return kaStr.localeCompare(kbStr, undefined, opts);
  }
  if (isDir(a) && isDir(b)) {
    const ka = orderBy === 'title' ? a.label : a.name;
    const kb = orderBy === 'title' ? b.label : b.name;
    return String(ka ?? '').localeCompare(String(kb ?? ''), undefined, opts);
  }

  // fallback (should be unreachable because of grouping)
  return 0;
}

const toLabel = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The tree without `draft: true` pages, and without folders left empty, for
 * the sidebar. Breadcrumbs keep the full tree, so a draft page (reachable by
 * URL) still finds its own trail.
 */
export function withoutDrafts<M>(nodes: Array<Node<M>>): Array<Node<M>> {
  return nodes.flatMap((n): Array<Node<M>> => {
    if (isFile(n)) return isDraft(n.metadata) ? [] : [n];
    const children = withoutDrafts(n.children);
    return children.length ? [{ ...n, children }] : [];
  });
}
