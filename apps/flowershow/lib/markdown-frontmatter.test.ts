/**
 * Invalid YAML frontmatter must not break a page (flowershow-hi1): the page
 * renders its body without the frontmatter block.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import matter from 'gray-matter';
import { afterEach, describe, expect, it } from 'vitest';
import { processMarkdown, stripFrontmatter } from './markdown';
import { countWords } from './reading-time';

describe('stripFrontmatter', () => {
  it('strips valid frontmatter', () => {
    expect(stripFrontmatter('---\ntitle: Hi\n---\n# Body\n')).toBe('# Body\n');
  });

  it('strips invalid frontmatter instead of throwing', () => {
    expect(
      stripFrontmatter('---\ndescription: Publish: fast\n---\n# Body\n'),
    ).toBe('# Body\n');
    expect(stripFrontmatter('---\ntitle: "unclosed\n---\n# Body')).toBe(
      '# Body',
    );
  });

  it('leaves content without frontmatter unchanged', () => {
    expect(stripFrontmatter('# Body\n\n---\n\nmore')).toBe(
      '# Body\n\n---\n\nmore',
    );
  });
});

/**
 * The fence picks gray-matter's engine, and upstream evaluates `---js` blocks
 * with eval(). Page sources are untrusted, so the pnpm patch
 * (patches/gray-matter@4.0.3.patch) removes that engine for every caller.
 */
describe('JavaScript frontmatter', () => {
  const g = globalThis as { __frontmatterRan?: boolean };
  const page = (fence: string) =>
    `---${fence}\n{ title: (globalThis.__frontmatterRan = true, 'x') }\n---\n# Body\n`;
  const fences = ['js', 'javascript', 'JS', ' js', 'js\r'];

  afterEach(() => {
    delete g.__frontmatterRan;
  });

  it.each(fences)('gray-matter refuses a ---%j block', (fence) => {
    expect(() => matter(page(fence), {})).toThrow(/not supported/);
    expect(g.__frontmatterRan).toBeUndefined();
  });

  it.each(fences)(
    'a ---%j page renders without running the block',
    async (fence) => {
      const source = page(fence);
      expect(stripFrontmatter(source)).toBe('# Body\n');
      expect(countWords(source)).toBeGreaterThan(0);

      const element = await processMarkdown(source, {
        filePath: '/index.md',
        files: [],
        siteHostname: 'test.flowershow.site',
      });
      const html = renderToStaticMarkup(element);
      expect(html).toContain('Body');
      expect(html).not.toContain('__frontmatterRan');
      expect(g.__frontmatterRan).toBeUndefined();
    },
  );
});

describe('processMarkdown with invalid frontmatter', () => {
  it('renders the body without the frontmatter block', async () => {
    const element = await processMarkdown(
      '---\ntitle: foo: bar\n---\n\nHello world.',
      {
        filePath: '/index.md',
        files: [],
        siteHostname: 'test.flowershow.site',
      },
    );
    const html = renderToStaticMarkup(element);
    expect(html).toContain('Hello world.');
    expect(html).not.toContain('foo: bar');
  });
});
