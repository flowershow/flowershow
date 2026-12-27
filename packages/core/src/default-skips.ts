/**
 * Files GitHub sync doesn't publish unless `contentInclude` names them: the list
 * of `fl` (apps/cli/internal/files/files.go) without `dist/`, `build/` and
 * `coverage/`, which someone committed and can be real pages. A trailing `/`
 * means folders only.
 */
export const DEFAULT_SKIPS = [
  '.git/',
  '.gitignore',
  '.flowershow',
  'node_modules/',
  '.DS_Store',
  'Thumbs.db',
  '.env',
  '.env.*',
  '*.log',
  '.cache/',
  '.next/',
  '.vercel/',
  '.turbo/',
  '.nyc_output/',
  // AI coding tools: settings, prompts, chat logs and sometimes keys.
  '.agent/',
  '.agents/',
  '.aider*',
  '.amazonq/',
  '.augment/',
  '.claude/',
  '.cline/',
  '.clinerules',
  '.codex/',
  '.continue/',
  '.cursor/',
  '.cursorrules',
  '.factory/',
  '.gemini/',
  '.goose/',
  '.junie/',
  '.kiro/',
  '.mcp.json',
  '.opencode/',
  '.qwen/',
  '.roo/',
  '.serena/',
  '.specstory/',
  '.trae/',
  '.windsurf/',
  '.windsurfrules',
];

/** `error` of the canceled PublishFile that records a skipped file or folder. */
export const SKIPPED_BY_DEFAULT = 'Skipped by default';

const RULES = DEFAULT_SKIPS.map((pattern) => ({
  folderOnly: pattern.endsWith('/'),
  name: new RegExp(
    `^${pattern.replace(/\/$/, '').replace(/\./g, '\\.').replace('*', '.*')}$`,
    's',
  ),
}));

/**
 * What the default list skips `path` (relative to the site root) for: the file
 * itself, or the folder it is in (`docs/node_modules/`). Null when it is published.
 * A `contentInclude` entry brings back what it names, but the list still applies
 * to everything below it: `/.claude/skills` doesn't publish `.claude/skills/.env`.
 */
export function skippedByDefault(
  path: string,
  includes: string[] = [],
): string | null {
  // The longest entry that holds `path` leaves the least below it.
  const named = includes
    .map((entry) => entry.replace(/^\/|\/$/g, ''))
    .filter((rule) => rule && (path === rule || path.startsWith(`${rule}/`)))
    .reduce((a, b) => (b.length > a.length ? b : a), '');
  if (path === named) return null;
  const prefix = named && `${named}/`;
  const skipped = firstMatch(path.slice(prefix.length));
  return skipped && prefix + skipped;
}

function firstMatch(path: string): string | null {
  const names = path.split('/');
  const isFolder = (index: number) => index < names.length - 1;
  const index = names.findIndex((name, i) =>
    RULES.some(
      (rule) => rule.name.test(name) && (isFolder(i) || !rule.folderOnly),
    ),
  );
  if (index === -1) return null;
  return names.slice(0, index + 1).join('/') + (isFolder(index) ? '/' : '');
}
