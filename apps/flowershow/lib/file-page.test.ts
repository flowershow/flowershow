import { describe, expect, it } from 'vitest';
import { filePageYieldsTo } from './file-page';

describe('filePageYieldsTo', () => {
  it('yields to a folder with a page under it', () => {
    expect(filePageYieldsTo('/blog', ['blog/a.md', 'blog.pdf'])).toBe(true);
    expect(filePageYieldsTo('/blog', ['blog/x/a.mdx'])).toBe(true);
    expect(filePageYieldsTo('/blog', ['blog/a.canvas'])).toBe(true);
    expect(filePageYieldsTo('/blog', ['blog/a.html'])).toBe(true);
  });

  it('does not yield to a folder with only non-page files', () => {
    expect(filePageYieldsTo('/blog', ['blog/a.png', 'blog.pdf'])).toBe(false);
    expect(filePageYieldsTo('/blog', ['blogger/a.md', 'blog.pdf'])).toBe(false);
  });

  it('matches +-encoded spaces', () => {
    expect(filePageYieldsTo('/my+blog', ['my blog/a.md'])).toBe(true);
    expect(filePageYieldsTo('/a%2Bb', ['a+b/a.md'])).toBe(true);
    expect(filePageYieldsTo('/caf%C3%A9', ['caf\u00e9/a.md'])).toBe(true);
    expect(filePageYieldsTo('/a%26b', ['a&b/a.md'])).toBe(true);
    expect(filePageYieldsTo('/blog/sub', ['blog/sub/a.md'])).toBe(true);
  });

  it('yields to /tags and below', () => {
    expect(filePageYieldsTo('/tags', ['tags.pdf'])).toBe(true);
    expect(filePageYieldsTo('/tags/foo', [])).toBe(true);
    expect(filePageYieldsTo('/tagsfoo', [])).toBe(false);
  });

  it('yields to changelog folder URLs', () => {
    expect(filePageYieldsTo('/changelog', ['changelog.pdf'])).toBe(true);
    expect(filePageYieldsTo('/docs/Changelog', [])).toBe(true);
  });

  it('does not yield otherwise', () => {
    expect(filePageYieldsTo('/report', ['report.pdf'])).toBe(false);
  });
});
