import { describe, expect, it } from 'vitest';
import { isPathVisible } from './content-filter';

describe('isPathVisible', () => {
  it.each([
    ['notes/a.md', [], [], true],
    ['notes/a.md', [], ['/notes'], false],
    ['notes/a.md', [], ['notes/'], false],
    ['notes.md', [], ['/notes'], true],
    ['notes-2/a.md', [], ['/notes'], true],
    ['blog/a.md', ['/blog'], [], true],
    ['about.md', ['/blog'], [], false],
    ['blog/_archive/a.md', ['/blog'], ['/blog/_archive'], false],
    ['prive\u0301/a.md', [], ['/priv\u00e9'], false],
    ['config.json', ['/blog'], ['/config.json'], true],
    ['custom.css', ['/blog'], [], true],
  ])('%s with include %j and exclude %j: %s', (path, inc, exc, visible) => {
    expect(isPathVisible(path, inc, exc)).toBe(visible);
  });
});
