/**
 * Folders and files where AI coding tools keep settings, prompts, chat logs
 * and sometimes keys. `fl` has the same list in
 * apps/cli/internal/files/agent_paths.go.
 */
const AGENT_NAMES = new Set([
  '.agent',
  '.agents',
  '.amazonq',
  '.augment',
  '.claude',
  '.cline',
  '.clinerules',
  '.codex',
  '.continue',
  '.cursor',
  '.cursorrules',
  '.factory',
  '.gemini',
  '.goose',
  '.junie',
  '.kiro',
  '.mcp.json',
  '.opencode',
  '.qwen',
  '.roo',
  '.serena',
  '.specstory',
  '.trae',
  '.windsurf',
  '.windsurfrules',
]);

/**
 * Whether the file at `path` (relative to the site root) belongs to an AI
 * coding tool and so isn't published. A `contentInclude` entry that itself
 * names such a path publishes it: `/` alone doesn't, `/.claude/skills` does.
 */
export function isSkippedAgentPath(
  path: string,
  includes: string[] = [],
): boolean {
  const file = clean(path);
  return (
    hasAgentName(file) &&
    !includes.some((entry) => {
      const rule = clean(entry);
      return (
        hasAgentName(rule) && (file === rule || file.startsWith(`${rule}/`))
      );
    })
  );
}

function hasAgentName(path: string): boolean {
  return path
    .split('/')
    .some((name) => AGENT_NAMES.has(name) || name.startsWith('.aider'));
}

/** NFC: macOS may spell `é` in a file name as two characters. */
function clean(path: string): string {
  return path.replace(/^\/|\/$/g, '').normalize('NFC');
}
