import { describe, expect, it } from 'vitest';
import { hasOwnHeading } from './hero-heading';

describe('hasOwnHeading', () => {
  it.each([
    ['a different heading', '# An emerging field\n\nText', true],
    ['after frontmatter', '---\ntitle: Places\n---\n\n# Other\n', true],
    ['after a comment', '<!-- note -->\n\n# Other\n', true],
    ['after an MDX import', "import X from './x'\n\n# Other\n", true],
    ['after an MDX comment', '{/* note */}\n\n# Other\n', true],
    ['after a link definition', '[a]: /a\n\n# Other\n', true],
    ['underlined heading', 'Other\n=====\n\nText', true],
    ['the same heading', '# Places to grow\n\nText', false],
    ['same but for case and formatting', '# Places *to* Grow!\n', false],
    ['same with a link', '# [Places](/a_b) to grow\n', false],
    ['same with a wikilink', '# [[Some page|Places]] to grow\n', false],
    ['same underlined', 'Places to grow\n===\n', false],
    ['text first', 'Text\n\n# Other\n', false],
    ['a smaller heading first', '## Other\n', false],
    ['no text', '', false],
  ])('%s', (_name, body, expected) => {
    expect(hasOwnHeading(body, 'Places to grow')).toBe(expected);
  });

  // The title is then made from the heading's source (extractTitle in the worker)
  it.each([
    ['# My snake_case & \\* notes', 'My snakecase & \\ notes'],
    ['# See [[Some page|this]]', 'See Some page|this'],
    [
      '# Project [![Build](b.svg)](https://ci.example/x)',
      'Project ![Build](https://ci.example/x)',
    ],
    ['# Salt &amp; pepper<br>today', 'Salt &amp; pepper<brtoday'],
  ])('a title taken from the heading %s', (body, title) => {
    expect(hasOwnHeading(body, title)).toBe(false);
  });

  it('compares letters of any script, and emoji alone', () => {
    expect(hasOwnHeading('# 静かな学び', '静かな学び')).toBe(false);
    expect(hasOwnHeading('# 静かな学び', '別の題')).toBe(true);
    expect(hasOwnHeading('# 🌱', '🌱')).toBe(false);
    expect(hasOwnHeading('# 🌱', 'Places')).toBe(true);
  });

  it('counts any heading when the hero has no title', () => {
    expect(hasOwnHeading('# Other', '')).toBe(true);
    expect(hasOwnHeading('# Other', undefined)).toBe(true);
  });
});
