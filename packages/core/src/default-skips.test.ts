import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DEFAULT_SKIPS, skippedByDefault } from './default-skips';

// fl's tests read the same cases (apps/cli/internal/files/files_test.go).
const cases = JSON.parse(
  readFileSync(new URL('./default-skips.cases.json', import.meta.url), 'utf8'),
) as [string, string[], string | null][];

it.each([
  ...cases,
  // Only fl skips build output.
  ['build/index.md', [], null] as (typeof cases)[number],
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
