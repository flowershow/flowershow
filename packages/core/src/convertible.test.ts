import { describe, expect, test } from 'vitest';
import {
  CONVERTIBLE_EXTENSIONS,
  derivedAssetKey,
  derivedAssetUrlPath,
  derivedMarkdownKey,
  derivedPrefix,
  FILE_PAGE_EXTENSIONS,
  isConvertiblePath,
  isFilePagePath,
  isMarkdownLikePage,
  MARKDOWN_LIKE_EXTENSIONS,
  onlyFilePageSlug,
  PAGE_EXTENSIONS,
  pageRank,
  pageSlugFromPath,
  parseDerivedUrlPath,
} from './convertible';
import { filePathToSlug } from './file-path-to-slug';

describe('convertible helpers', () => {
  test('constants', () => {
    expect(CONVERTIBLE_EXTENSIONS.has('docx')).toBe(true);
    expect(MARKDOWN_LIKE_EXTENSIONS).toEqual(['md', 'mdx', 'docx']);
  });

  test('isConvertiblePath', () => {
    expect(isConvertiblePath('a/Report.DOCX')).toBe(true);
    expect(isConvertiblePath('a/report.md')).toBe(false);
    expect(isConvertiblePath('docx')).toBe(false);
  });

  test('isMarkdownLikePage', () => {
    expect(isMarkdownLikePage('x.docx')).toBe(true);
    expect(isMarkdownLikePage('x.MD')).toBe(true);
    expect(isMarkdownLikePage('x.mdx')).toBe(true);
    expect(isMarkdownLikePage('x.canvas')).toBe(false);
  });

  test('derived keys', () => {
    expect(derivedPrefix('a/r.docx')).toBe('derived/a/r.docx/');
    expect(derivedMarkdownKey('s1', 'My Notes/r.docx', 'abc')).toBe(
      's1/main/derived/My Notes/r.docx/abc/index.md',
    );
    expect(derivedAssetKey('s1', 'r.docx', 'abc', 'image1.png')).toBe(
      's1/main/derived/r.docx/abc/image1.png',
    );
  });

  test('derivedAssetUrlPath', () => {
    expect(
      derivedAssetUrlPath('My Notes/r (1).docx', 'abc', 'image1.png'),
    ).toBe('/_derived/My%20Notes/r%20(1).docx/abc/image1.png');
  });

  test('parseDerivedUrlPath', () => {
    expect(parseDerivedUrlPath('_derived/My Notes/r.docx/abc/image1.png')).toBe(
      'derived/My Notes/r.docx/abc/image1.png',
    );
    expect(parseDerivedUrlPath('/_derived/a/b.docx/abc/i.png')).toBe(
      'derived/a/b.docx/abc/i.png',
    );
    expect(parseDerivedUrlPath('_derived/../x/abc/i.png')).toBeNull();
    expect(parseDerivedUrlPath('_derived/a//i.png')).toBeNull();
    expect(parseDerivedUrlPath('other/a/i.png')).toBeNull();
    expect(parseDerivedUrlPath('_derived/')).toBeNull();
  });

  test('pageSlugFromPath', () => {
    expect(pageSlugFromPath('docs/Q3 Report.docx')).toBe('/docs/Q3+Report');
    expect(pageSlugFromPath('index.docx')).toBe('/');
    expect(pageSlugFromPath('docs/README.docx')).toBe('/docs');
    expect(pageSlugFromPath('docs/a.md')).toBe('/docs/a');
    expect(pageSlugFromPath('a.png')).toBeNull();
  });

  test('filePathToSlug is unchanged for docx', () => {
    expect(filePathToSlug('report.docx')).toBe('/report.docx');
  });
});

describe('file page helpers', () => {
  test('constants', () => {
    expect(FILE_PAGE_EXTENSIONS.has('pdf')).toBe(true);
    expect(FILE_PAGE_EXTENSIONS.has('csv')).toBe(true);
    expect(FILE_PAGE_EXTENSIONS.has('tsv')).toBe(true);
    expect(PAGE_EXTENSIONS).toEqual(['md', 'mdx', 'docx', 'pdf', 'csv', 'tsv']);
  });

  test('pageSlugFromPath for file pages strips only the extension', () => {
    expect(pageSlugFromPath('report.pdf')).toBe('/report');
    expect(pageSlugFromPath('/report.pdf')).toBe('/report');
    expect(pageSlugFromPath('Docs/Q3 Report.pdf')).toBe(
      pageSlugFromPath('Docs/Q3 Report.docx'),
    );
    expect(pageSlugFromPath('Docs/Q3 Report.pdf')).toBe('/Docs/Q3+Report');
    expect(pageSlugFromPath('index.pdf')).toBe('/index');
    expect(pageSlugFromPath('docs/README.pdf')).toBe('/docs/README');
  });

  test('csv and tsv are file pages with their own slugs and ranks', () => {
    expect(pageSlugFromPath('data/Sales 2024.csv')).toBe('/data/Sales+2024');
    expect(pageSlugFromPath('data.tsv')).toBe('/data');
    expect(isFilePagePath('a/B.CSV')).toBe(true);
    expect(isFilePagePath('a.tsv')).toBe(true);
    expect(pageRank('data.pdf')).toBeLessThan(pageRank('data.csv'));
    expect(pageRank('data.csv')).toBeLessThan(pageRank('data.tsv'));
  });

  test('isFilePagePath', () => {
    expect(isFilePagePath('a/B.PDF')).toBe(true);
    expect(isFilePagePath('a.md')).toBe(false);
  });

  test('pageRank', () => {
    expect(pageRank('a.md')).toBe(0);
    expect(pageRank('a.mdx')).toBe(0);
    expect(pageRank('a.canvas')).toBe(0);
    expect(pageRank('a.md')).toBeLessThan(pageRank('a.docx'));
    expect(pageRank('a.docx')).toBeLessThan(pageRank('a.pdf'));
    expect(pageRank('a.pdf')).toBeLessThan(pageRank('a.csv'));
    expect(pageRank('a.csv')).toBeLessThan(pageRank('a.tsv'));
    expect(pageRank('a.png')).toBe(Infinity);
  });

  test('isMarkdownLikePage is false for pdf', () => {
    expect(isMarkdownLikePage('a.pdf')).toBe(false);
  });

  test('onlyFilePageSlug', () => {
    expect(onlyFilePageSlug(['docs/My Report.pdf', 'a.png'])).toBe(
      '/docs/My+Report',
    );
    expect(onlyFilePageSlug(['a.pdf', 'index.md'])).toBe('');
    expect(onlyFilePageSlug(['a.pdf', 'index.html'])).toBe('');
    expect(onlyFilePageSlug(['a.png'])).toBe('');
  });
});
