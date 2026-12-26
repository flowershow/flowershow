import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DEFAULT_SKIPS, skippedByDefault } from './default-skips';

it.each<[string, string[], string | null]>([
  ['README.md', [], null],
  ['.env', [], '.env'],
  ['app/.env.local', [], 'app/.env.local'],
  ['.envrc', [], null],
  ['logs/debug.log', [], 'logs/debug.log'],
  ['docs/build/a/index.md', [], 'docs/build/'],
  ['docs/build', [], null],
  ['build.md', [], null],
  // `/` and a parent folder don't bring files back; naming them does.
  ['.env', ['/'], '.env'],
  ['docs/build/index.md', ['/docs'], 'docs/build/'],
  ['.env', ['/', '/.env'], null],
  ['docs/build/index.md', ['docs/build/'], null],
  ['node_modules/a/dist/x.js', ['/node_modules/a'], null],
  ['node_modules/ab/x.js', ['/node_modules/a'], 'node_modules/'],
])('%s with %j: %s', (path, includes, skipped) => {
  expect(skippedByDefault(path, includes)).toBe(skipped);
});

it('has the same list as fl', () => {
  const source = readFileSync(
    new URL('../../../apps/cli/internal/files/files.go', import.meta.url),
    'utf8',
  );
  const list = source.split('var defaultIgnorePatterns')[1]!.split('\n}')[0]!;
  expect([...list.matchAll(/^\t"([^"]+)"/gm)].map((match) => match[1])).toEqual(
    DEFAULT_SKIPS,
  );
});
