import { describe, expect, it } from 'vitest';
import { isSkippedAgentPath } from './agent-paths';

// The same cases as apps/cli/internal/files/agent_paths_test.go.
const CASES: [path: string, includes: string[], skipped: boolean][] = [
  ['.claude/settings.json', [], true],
  ['/.claude/settings.json', [], true],
  ['app/.cursor/rules/a.mdc', [], true],
  ['.mcp.json', [], true],
  ['.aider.chat.history.md', [], true],
  ['CLAUDE.md', [], false],
  ['AGENTS.md', [], false],
  ['skills/a/SKILL.md', [], false],
  ['claude/notes.md', [], false],
  ['.claude-notes/a.md', [], false],
  ['.well-known/security.txt', [], false],
  ['.claude/settings.json', ['/'], true],
  ['.claude/skills/a.md', ['/', '/.claude/skills'], false],
  ['.claude/skills/a.md', ['.claude/skills/'], false],
  ['.claude/settings.json', ['/', '/.claude/skills'], true],
  ['.claude/skills-old/a.md', ['/.claude/skills'], true],
  ['app/.claude/a.md', ['/app'], true],
  ['.claude/caf\u0065\u0301.md', ['/.claude/caf\u00e9.md'], false],
];

describe('isSkippedAgentPath', () => {
  it.each(CASES)('%s with contentInclude %j: %s', (path, includes, skipped) => {
    expect(isSkippedAgentPath(path, includes)).toBe(skipped);
  });
});
