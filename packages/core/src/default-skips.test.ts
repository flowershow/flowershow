import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DEFAULT_SKIPS, skippedByDefault } from './default-skips';

it.each<[string, string[], string | null]>([
  ['README.md', [], null],
  ['.env', [], '.env'],
  ['app/.env.local', [], 'app/.env.local'],
  ['.envrc', [], null],
  ['logs/debug.log', [], 'logs/debug.log'],
  ['docs/.cache/a/index.md', [], 'docs/.cache/'],
  ['docs/.cache', [], null],
  ['build/index.md', [], null],
  ['app/.claude/settings.json', [], 'app/.claude/'],
  ['.aider.chat.history.md', [], '.aider.chat.history.md'],
  ['.mcp.json', [], '.mcp.json'],
  ['CLAUDE.md', [], null],
  ['AGENTS.md', [], null],
  ['skills/a/SKILL.md', [], null],
  ['.claude/skills/a.md', ['/', '/.claude/skills'], null],
  ['.claude/settings.json', ['/', '/.claude/skills'], '.claude/'],
  // `/` and a parent folder don't bring files back; naming them does.
  ['.env', ['/'], '.env'],
  ['docs/.cache/index.md', ['/docs'], 'docs/.cache/'],
  ['.env', ['/', '/.env'], null],
  ['docs/.cache/index.md', ['docs/.cache/'], null],
  ['node_modules/a/dist/x.js', ['/node_modules/a'], null],
  ['node_modules/ab/x.js', ['/node_modules/a'], 'node_modules/'],
])('%s with %j: %s', (path, includes, skipped) => {
  expect(skippedByDefault(path, includes)).toBe(skipped);
});

it('has the same list as fl, apart from build output', () => {
  const source = readFileSync(
    new URL('../../../apps/cli/internal/files/files.go', import.meta.url),
    'utf8',
  );
  const list = source.split('var defaultIgnorePatterns')[1]!.split('\n}')[0]!;
  const names = [...list.matchAll(/^\t"([^"]+)"/gm)].map((match) => match[1]!);
  expect(names.filter((name) => !DEFAULT_SKIPS.includes(name))).toEqual([
    'dist/',
    'build/',
    'coverage/',
  ]);
  expect(DEFAULT_SKIPS.filter((name) => !names.includes(name))).toEqual([]);
});
