/**
 * Files that aren't published unless `contentInclude` names them: the same list
 * as `fl` (apps/cli/internal/files/files.go). A trailing `/` means folders only.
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
  'dist/',
  'build/',
  '.next/',
  '.vercel/',
  '.turbo/',
  'coverage/',
  '.nyc_output/',
];

const RULES = DEFAULT_SKIPS.map((pattern) => ({
  folderOnly: pattern.endsWith('/'),
  name: new RegExp(
    `^${pattern.replace(/\/$/, '').replace(/\./g, '\\.').replace('*', '.*')}$`,
    's',
  ),
}));

/**
 * What the default list skips `path` (relative to the site root) for: the file
 * itself, or the folder it is in (`docs/build/`). Null when it is published.
 * A `contentInclude` entry brings files back only when it names something on
 * the list: `/build` does, `/` doesn't.
 */
export function skippedByDefault(
  path: string,
  includes: string[] = [],
): string | null {
  const skipped = firstMatch(path);
  if (skipped === null) return null;
  const broughtBack = includes.some((entry) => {
    const rule = entry.replace(/^\/|\/$/g, '');
    return (
      firstMatch(`${rule}/`) !== null &&
      (path === rule || path.startsWith(`${rule}/`))
    );
  });
  return broughtBack ? null : skipped;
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
