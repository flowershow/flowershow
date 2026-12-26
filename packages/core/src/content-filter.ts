/**
 * Whether a site's `contentInclude` / `contentExclude` rules let the file at
 * `path` (relative to the site root) be published. A rule is a file or a
 * folder; exclude wins over include, and an empty include list means
 * everything. `config.json` and `custom.css` are always published.
 * `fl` has the same rules in apps/cli/internal/files/visibility.go.
 */
export function isPathVisible(
  path: string,
  includes: string[],
  excludes: string[],
): boolean {
  const normalized = normalize(path);
  if (normalized === '/config.json' || normalized === '/custom.css')
    return true;
  if (matches(normalized, excludes)) return false;
  if (matches(normalized, includes)) return true;
  return !includes[0];
}

/** NFC: macOS may spell `é` in a file name as two characters. */
function normalize(path: string): string {
  return (path.startsWith('/') ? path : `/${path}`)
    .replace(/\/$/, '')
    .normalize('NFC');
}

function matches(path: string, rules: string[]): boolean {
  return rules.some((rule) => {
    const item = normalize(rule);
    return item === path || path.startsWith(`${item}/`);
  });
}
