import { describe, expect, it } from 'vitest';
import {
  hasPermalink,
  pageSlugFromName,
  pastedFile,
  suggestPageName,
  unpublishableReason,
} from './pasted-page';

describe('pastedFile', () => {
  it('is a README.md holding the text, unless given a path', async () => {
    const file = pastedFile('# Héllo');
    expect(file.name).toBe('README.md');
    expect(file.size).toBe(new TextEncoder().encode('# Héllo').length);
    expect(pastedFile('x', 'about.md').name).toBe('about.md');
  });
});

describe('suggestPageName', () => {
  it.each([
    ['# My page\n\ntext', 'My page'],
    ['intro\n\n# Later heading #\n', 'Later heading'],
    ['---\ntitle: "From frontmatter"\n---\n# Heading', 'From frontmatter'],
    ['---\ndate: 2026-01-01\n---\n# Heading', 'Heading'],
    ['## Only a subheading', ''],
    ['plain text', ''],
  ])('%j → %j', (markdown, name) => {
    expect(suggestPageName(markdown)).toBe(name);
  });
});

describe('pageSlugFromName', () => {
  it.each([
    ['My page', 'my-page'],
    ['What’s new? (2026)', 'whats-new-2026'],
    ['Über uns', 'über-uns'],
    ['日本語', '日本語'],
  ])('%j → %j', (name, slug) => {
    expect(pageSlugFromName(name)).toBe(slug);
  });

  it.each(['', '  ', '???', 'README', 'Index', 'Tags', 'Changelog', 'Blog'])(
    'refuses %j',
    (name) => {
      expect(pageSlugFromName(name)).toBeNull();
    },
  );

  it('cannot leave the site root or name a hidden file', () => {
    expect(pageSlugFromName('../../etc/passwd')).toBe('etcpasswd');
    expect(pageSlugFromName('_footer.html')).toBe('footerhtml');
  });

  it('caps the length', () => {
    expect(pageSlugFromName('a '.repeat(200))!.length).toBeLessThanOrEqual(80);
  });
});

describe('frontmatter that changes what gets published', () => {
  it('spots publish: false only in the frontmatter', () => {
    expect(unpublishableReason('---\npublish: false\n---\nx')).toBeTruthy();
    expect(unpublishableReason('---\npublish: true\n---\nx')).toBeNull();
    expect(unpublishableReason('# Hi\n\npublish: false')).toBeNull();
  });

  it('spots a permalink only in the frontmatter', () => {
    expect(hasPermalink('---\npermalink: /about\n---\nx')).toBe(true);
    expect(hasPermalink('---\n"permalink": /about\n---\nx')).toBe(true);
    expect(hasPermalink('# Hi\n\npermalink: /about')).toBe(false);
  });
});
