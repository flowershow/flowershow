import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  computeAppPath,
  extractImageDimensions,
  isMarkdownPage,
  extractLinks,
  extractTags,
  extractTitle,
  handleMessage,
  revalidateIfPublishDone,
  isSupportedImagePath,
  RETRY_DELAYS,
  normalizePermalink,
  parseMarkdown,
  parseObjectKey,
  safeExtractDescription,
  syncTags,
} from '../../src/queue-consumer.js';
import { isDraft } from '@flowershow/core';
import { computeGitBlobSha } from '../../src/github.js';
import wranglerConfig from '../../wrangler.flowershow.toml?raw';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Zx9QAAAAASUVORK5CYII=';

test('extractTitle - basic H1 heading', async () => {
  const markdown = '# Simple Title\n\nSome content here.';
  const result = await extractTitle(markdown);
  expect(result).toBe('Simple Title');
});

test('extractTitle - H1 heading with leading whitespace', async () => {
  const markdown = '   # Title with Leading Spaces\n\nContent follows.';
  const result = await extractTitle(markdown);
  expect(result).toBe('Title with Leading Spaces');
});

test('extractTitle - H1 heading with trailing whitespace', async () => {
  const markdown = '# Title with Trailing Spaces   \n\nContent follows.';
  const result = await extractTitle(markdown);
  expect(result).toBe('Title with Trailing Spaces');
});

test('extractTitle - removes wikilinks', async () => {
  const markdown = '# Title with [[Wikilink]] in it\n\nContent here.';
  const result = await extractTitle(markdown);
  expect(result).toBe('Title with Wikilink in it');
});

test('extractTitle - removes common mark links but keeps text', async () => {
  const markdown =
    '# Title with [link text](https://example.com) in it\n\nContent.';
  const result = await extractTitle(markdown);
  expect(result).toBe('Title with link text in it');
});

test('extractTitle - removes markdown formatting characters', async () => {
  const markdown =
    '# Title with *bold* and _italic_ and ~strikethrough~ and `code`\n\nContent.';
  const result = await extractTitle(markdown);
  expect(result).toBe('Title with bold and italic and strikethrough and code');
});

test('extractTitle - content before H1', async () => {
  const markdown = 'Some text\n# This is the title\n\nMore content.';
  const result = await extractTitle(markdown);
  expect(result).toBeNull();
});

test('extractTitle - multiple H1 headings returns first one', async () => {
  const markdown =
    '# First Title\n\nSome content.\n\n# Second Title\n\nMore content.';
  const result = await extractTitle(markdown);
  expect(result).toBe('First Title');
});

test('extractTitle - no H1 heading returns null', async () => {
  const markdown = '## H2 Heading\n\nSome content without H1.';
  const result = await extractTitle(markdown);
  expect(result).toBeNull();
});

test('extractTitle - empty string returns null', async () => {
  const markdown = '';
  const result = await extractTitle(markdown);
  expect(result).toBeNull();
});

test('extractTitle - H1 with only hash symbol returns null', async () => {
  const markdown = '#\n\nContent here.';
  const result = await extractTitle(markdown);
  expect(result).toBeNull();
});

test('normalizePermalink normalizes to leading slash, no trailing slash', () => {
  expect(normalizePermalink('/docs/page/')).toBe('/docs/page');
  expect(normalizePermalink('docs/page')).toBe('/docs/page');
  expect(normalizePermalink('/')).toBeNull();
  expect(normalizePermalink(undefined)).toBeNull();
});

test('parseMarkdown defaults publish to true', async () => {
  const { metadata, permalink, shouldPublish } = await parseMarkdown({
    markdown: '# Hello',
    path: 'hello.md',
  });

  expect(metadata.title).toBe('Hello');
  expect(metadata.publish).toBe(true);
  expect(permalink).toBeNull();
  expect(shouldPublish).toBe(true);
});

test('parseMarkdown preserves explicit publish false and normalizes permalink', async () => {
  const markdown = `---\npublish: false\npermalink: /posts/intro/\n---\n# Intro`;
  const { metadata, permalink, shouldPublish } = await parseMarkdown({
    markdown,
    path: 'intro.md',
  });

  expect(metadata.publish).toBe(false);
  expect(permalink).toBe('/posts/intro');
  expect(shouldPublish).toBe(false);
});

test('isSupportedImagePath supports normalized image extensions', () => {
  expect(isSupportedImagePath('photo.jpg')).toBe(true);
  expect(isSupportedImagePath('photo.jpeg')).toBe(true);
  expect(isSupportedImagePath('scan.tif')).toBe(true);
  expect(isSupportedImagePath('scan.tiff')).toBe(true);
  expect(isSupportedImagePath('notes.md')).toBe(false);
});

test('extractImageDimensions returns dimensions for supported image', () => {
  const buffer = Buffer.from(TINY_PNG_BASE64, 'base64');
  const result = extractImageDimensions('tiny.png', buffer);

  expect(result).toEqual({ width: 1, height: 1 });
});

test('extractImageDimensions returns nulls for unsupported file type', () => {
  const result = extractImageDimensions('README.md', Buffer.from('# Hello'));

  expect(result).toEqual({ width: null, height: null });
});

test('parseMarkdown falls back to filename when no frontmatter title and no H1', async () => {
  const { metadata } = await parseMarkdown({
    markdown: 'Just some content without a heading.',
    path: 'docs/my-page.md',
  });

  expect(metadata.title).toBe('my-page');
});

test('parseMarkdown prefers frontmatter title over H1', async () => {
  const markdown = '---\ntitle: Frontmatter Title\n---\n# H1 Title';
  const { metadata } = await parseMarkdown({
    markdown,
    path: 'page.md',
  });

  expect(metadata.title).toBe('Frontmatter Title');
});

test('parseObjectKey parses valid key format', () => {
  const result = parseObjectKey('site-1/main/raw/docs/intro.md');

  expect(result).toEqual({
    siteId: 'site-1',
    branch: 'main',
    path: 'docs/intro.md',
  });
});

test('parseObjectKey parses key with nested path', () => {
  const result = parseObjectKey('mysite/feat-branch/raw/a/b/c/file.md');

  expect(result).toEqual({
    siteId: 'mysite',
    branch: 'feat-branch',
    path: 'a/b/c/file.md',
  });
});

test('parseObjectKey keeps a newline in the path', () => {
  expect(parseObjectKey('site-1/main/raw/a\nb.md')?.path).toBe('a\nb.md');
});

test.each([
  'invalid-key-without-raw-segment',
  'site/branch/notraw/file.md',
  'site-1/main/raw/',
])('parseObjectKey returns null for %s', (key) => {
  expect(parseObjectKey(key)).toBeNull();
});

// extractLinks

test('extractLinks - links into /_derived/ are skipped', () => {
  expect(
    extractLinks(
      '[img](/_derived/report.docx/abc/image1.png) [[/_derived/x/y]] [p](page.md)',
    ),
  ).toEqual([{ targetPath: 'page.md', linkType: 'commonmark' }]);
});

test('extractLinks - empty string returns empty array', () => {
  expect(extractLinks('')).toEqual([]);
});

test('extractLinks - basic embed ![[note]]', () => {
  expect(extractLinks('![[my-note]]')).toEqual([
    { targetPath: 'my-note', linkType: 'embed' },
  ]);
});

test('extractLinks - embed with alias strips alias', () => {
  expect(extractLinks('![[my-note|Display Name]]')).toEqual([
    { targetPath: 'my-note', linkType: 'embed' },
  ]);
});

test('extractLinks - embed with heading strips heading', () => {
  expect(extractLinks('![[my-note#Introduction]]')).toEqual([
    { targetPath: 'my-note', linkType: 'embed' },
  ]);
});

test('extractLinks - basic wikilink [[note]]', () => {
  expect(extractLinks('[[my-note]]')).toEqual([
    { targetPath: 'my-note', linkType: 'wikilink' },
  ]);
});

test('extractLinks - wikilink with alias strips alias', () => {
  expect(extractLinks('[[my-note|Display Name]]')).toEqual([
    { targetPath: 'my-note', linkType: 'wikilink' },
  ]);
});

test('extractLinks - wikilink with heading strips heading', () => {
  expect(extractLinks('[[my-note#Introduction]]')).toEqual([
    { targetPath: 'my-note', linkType: 'wikilink' },
  ]);
});

test('extractLinks - embed is not also captured as wikilink', () => {
  const links = extractLinks('![[my-note]]');
  expect(links).toHaveLength(1);
  expect(links[0].targetPath).toBe('my-note');
  expect(links[0].linkType).toBe('embed');
});

test('extractLinks - embed with .md extension is included', () => {
  expect(extractLinks('![[my-note.md]]')).toEqual([
    { targetPath: 'my-note.md', linkType: 'embed' },
  ]);
});

test('extractLinks - embed of image file is excluded', () => {
  expect(extractLinks('![[photo.png]]')).toEqual([]);
});

test('extractLinks - embed of video file is excluded', () => {
  expect(extractLinks('![[screencast.mp4]]')).toEqual([]);
});

test('extractLinks - embed of pdf is excluded', () => {
  expect(extractLinks('![[document.pdf]]')).toEqual([]);
});

test('extractLinks - commonmark internal link', () => {
  expect(extractLinks('[text](docs/page.md)')).toEqual([
    { targetPath: 'docs/page.md', linkType: 'commonmark' },
  ]);
});

test('extractLinks - commonmark link with fragment strips fragment', () => {
  expect(extractLinks('[text](docs/page.md#section)')).toEqual([
    { targetPath: 'docs/page.md', linkType: 'commonmark' },
  ]);
});

test('extractLinks - commonmark link with title attribute strips title', () => {
  expect(extractLinks('[text](docs/page.md "Page Title")')).toEqual([
    { targetPath: 'docs/page.md', linkType: 'commonmark' },
  ]);
});

test('extractLinks - commonmark https link is excluded', () => {
  expect(extractLinks('[text](https://example.com)')).toEqual([]);
});

test('extractLinks - commonmark http link is excluded', () => {
  expect(extractLinks('[text](http://example.com)')).toEqual([]);
});

test('extractLinks - commonmark mailto link is excluded', () => {
  expect(extractLinks('[text](mailto:user@example.com)')).toEqual([]);
});

test('extractLinks - commonmark fragment-only link is excluded', () => {
  expect(extractLinks('[text](#section)')).toEqual([]);
});

test('extractLinks - commonmark image embed is excluded', () => {
  expect(extractLinks('![alt text](image.png)')).toEqual([]);
});

test('extractLinks - links inside fenced code blocks are ignored', () => {
  const markdown = '```\n[[wikilink]]\n![[embed]]\n[text](page.md)\n```';
  expect(extractLinks(markdown)).toEqual([]);
});

test('extractLinks - links inside inline code are ignored', () => {
  const markdown = 'Use `[[wikilink]]` and `[text](page.md)` syntax.';
  expect(extractLinks(markdown)).toEqual([]);
});

test('extractLinks - deduplicates by targetPath keeping first occurrence', () => {
  const markdown = '[[note]] and [[note|alias]]';
  const links = extractLinks(markdown);
  expect(links).toHaveLength(1);
  expect(links[0]).toEqual({ targetPath: 'note', linkType: 'wikilink' });
});

test('extractLinks - wikilink with escaped pipe alias in table strips backslash and alias', () => {
  expect(extractLinks('| [[some-file\\|some alias]] |')).toEqual([
    { targetPath: 'some-file', linkType: 'wikilink' },
  ]);
});

test('extractLinks - embed with escaped pipe alias in table strips backslash and alias', () => {
  expect(extractLinks('| ![[some-file\\|some alias]] |')).toEqual([
    { targetPath: 'some-file', linkType: 'embed' },
  ]);
});

test('extractLinks - returns all three link types from mixed content', () => {
  const markdown =
    '![[some-note]] See [[other-note]] and [text](docs/page.md) for details.';
  expect(extractLinks(markdown)).toEqual([
    { targetPath: 'some-note', linkType: 'embed' },
    { targetPath: 'other-note', linkType: 'wikilink' },
    { targetPath: 'docs/page.md', linkType: 'commonmark' },
  ]);
});

// extractTags — merges frontmatter + inline body tags with source. Grammar edge
// cases are covered exhaustively in @flowershow/core's tags.test.ts; these tests
// pin the worker's extraction seam (frontmatter key handling + union + source).

test('extractTags - frontmatter list tags are frontmatter-sourced', () => {
  expect(extractTags('body with no tags', { tags: ['book', 'film'] })).toEqual([
    { tag: 'book', source: 'frontmatter' },
    { tag: 'film', source: 'frontmatter' },
  ]);
});

test('extractTags - inline body tags are inline-sourced', () => {
  expect(extractTags('I love #book and #film/noir', {})).toEqual([
    { tag: 'book', source: 'inline' },
    { tag: 'film/noir', source: 'inline' },
  ]);
});

test('extractTags - unions frontmatter and inline, deduped by identity', () => {
  const tags = extractTags('read #Book and #film', { tags: ['book'] });
  expect(tags).toEqual([
    { tag: 'book', source: 'frontmatter' },
    { tag: 'film', source: 'inline' },
  ]);
});

test('extractTags - accepts the singular `tag` frontmatter key', () => {
  expect(extractTags('no body tags', { tag: 'solo' })).toEqual([
    { tag: 'solo', source: 'frontmatter' },
  ]);
});

test('extractTags - inline tags inside code are ignored', () => {
  expect(extractTags('use `#book` then #real', {})).toEqual([
    { tag: 'real', source: 'inline' },
  ]);
});

test('extractTags - numeric-only inline tokens are not tags', () => {
  expect(extractTags('issue #1 and #123', {})).toEqual([]);
});

test('extractTags - no tags returns empty array', () => {
  expect(extractTags('plain body', {})).toEqual([]);
});

// syncTags — reconciles the Tag table for one blob on (re)publish, in one
// statement. The mock applies that statement's meaning to an in-memory table;
// the SQL itself runs only against a real Postgres.

function createMockTagSql(initial = []) {
  let store = initial.map((r) => ({ ...r }));
  const sql = async (strings, ...values) => {
    expect(strings.join('?')).toContain('INSERT INTO "Tag"');
    const [lockedSiteId, json, blobId, siteId, insertBlobId] = values;
    expect(lockedSiteId).toBe(siteId);
    expect(insertBlobId).toBe(blobId);
    const wanted = JSON.parse(json);
    store = store.filter(
      (r) =>
        r.blob_id !== blobId || wanted.some((w) => w.identity === r.identity),
    );
    for (const w of wanted) {
      const row = store.find(
        (r) => r.blob_id === blobId && r.identity === w.identity,
      );
      if (row) Object.assign(row, { tag: w.tag, source: w.source });
      else store.push({ ...w, site_id: siteId, blob_id: blobId });
    }
    sql.statements++;
    return [];
  };
  sql.statements = 0;
  sql.rows = () => store;
  return sql;
}

test('syncTags - inserts all tags for a blob with none, folding to identity', async () => {
  const sql = createMockTagSql([]);
  await syncTags(sql, 's1', 'b1', [
    { tag: 'Book', source: 'frontmatter' },
    { tag: 'film/noir', source: 'inline' },
  ]);
  expect(
    sql
      .rows()
      .map((r) => [r.identity, r.tag, r.source])
      .sort(),
  ).toEqual([
    ['book', 'Book', 'frontmatter'],
    ['film/noir', 'film/noir', 'inline'],
  ]);
});

test('syncTags - republish reconciles: adds new, removes stale, upserts casing/source', async () => {
  const sql = createMockTagSql([
    // deterministic ids in place of generateId() for the seed rows
    {
      id: 'x1',
      site_id: 's1',
      blob_id: 'b1',
      tag: 'book',
      identity: 'book',
      source: 'frontmatter',
    },
    {
      id: 'x2',
      site_id: 's1',
      blob_id: 'b1',
      tag: 'old',
      identity: 'old',
      source: 'inline',
    },
  ]);
  await syncTags(sql, 's1', 'b1', [
    { tag: 'Book', source: 'inline' }, // same identity → upsert casing + source
    { tag: 'film', source: 'inline' }, // brand new
  ]);
  const rows = sql.rows().filter((r) => r.blob_id === 'b1');
  expect(rows.map((r) => r.identity).sort()).toEqual(['book', 'film']);
  const book = rows.find((r) => r.identity === 'book');
  expect(book.id).toBe('x1'); // upserted the existing row, not a duplicate
  expect(book.tag).toBe('Book'); // display casing updated
  expect(book.source).toBe('inline'); // source updated
});

test("syncTags - never touches another blob's rows", async () => {
  const sql = createMockTagSql([
    {
      id: 'y1',
      site_id: 's1',
      blob_id: 'b2',
      tag: 'keep',
      identity: 'keep',
      source: 'frontmatter',
    },
  ]);
  await syncTags(sql, 's1', 'b1', [{ tag: 'new', source: 'inline' }]);
  expect(sql.rows().find((r) => r.blob_id === 'b2')?.identity).toBe('keep');
  expect(
    sql
      .rows()
      .filter((r) => r.blob_id === 'b1')
      .map((r) => r.identity),
  ).toEqual(['new']);
});

test("syncTags - clearing all tags deletes the blob's existing rows", async () => {
  const sql = createMockTagSql([
    {
      id: 'z1',
      site_id: 's1',
      blob_id: 'b1',
      tag: 'gone',
      identity: 'gone',
      source: 'inline',
    },
  ]);
  await syncTags(sql, 's1', 'b1', []);
  expect(sql.rows().filter((r) => r.blob_id === 'b1')).toEqual([]);
});

test('syncTags - sends one row per identity, or Postgres rejects them all', async () => {
  let sent;
  const sql = async (_strings, _siteId, json) => {
    sent = JSON.parse(json);
  };
  await syncTags(sql, 's1', 'b1', [
    { tag: '#a', source: 'frontmatter' },
    { tag: 'a', source: 'inline' },
  ]);
  expect(sent.map((r) => [r.identity, r.tag])).toEqual([['a', 'a']]);
});

test('syncTags - uses one statement, however many tags', async () => {
  const sql = createMockTagSql([]);
  await syncTags(
    sql,
    's1',
    'b1',
    ['a', 'b', 'c'].map((tag) => ({ tag, source: 'inline' })),
  );
  expect(sql.statements).toBe(1);
});

test("syncTags - locks the site's row before touching any tag", async () => {
  let text;
  const sql = async (strings) => {
    text = strings.join('?').replace(/\s+/g, ' ');
  };
  await syncTags(sql, 's1', 'b1', [{ tag: 'a', source: 'inline' }]);
  expect(text).toContain('SELECT id FROM "Site" WHERE id = ? FOR KEY SHARE');
  // Both writes read `site`, which is what makes Postgres take the lock first.
  const [, stale, insert] = text.split(/DELETE FROM "Tag"|INSERT INTO "Tag"/);
  expect(stale).toContain('EXISTS (SELECT FROM site)');
  expect(insert).toContain('(SELECT id FROM site)');
});

test('parseMarkdown - computes description from the opening sentence and flags it', async () => {
  const { metadata } = await parseMarkdown({
    markdown: '---\ntitle: T\n---\n# T\n\nFirst para here.\n\nSecond.',
    path: 'a.md',
  });
  expect(metadata.description).toBe('First para here.');
  expect(metadata.computed).toEqual(['description']);
});

test('parseMarkdown - keeps an author description and does not flag it', async () => {
  const { metadata } = await parseMarkdown({
    markdown: '---\ntitle: T\ndescription: Mine\n---\nBody para.',
    path: 'a.md',
  });
  expect(metadata.description).toBe('Mine');
  expect(metadata.computed).toBeUndefined();
});

test('parseMarkdown - flags a computed title', async () => {
  const { metadata } = await parseMarkdown({
    markdown: '# From Heading\n\nBody.',
    path: 'a.md',
  });
  expect(metadata.title).toBe('From Heading');
  expect(metadata.computed).toEqual(['title', 'description']);
});

test('parseMarkdown - no description when the body has no prose', async () => {
  const { metadata } = await parseMarkdown({
    markdown: '---\ntitle: T\n---\n![[only.png]]',
    path: 'a.md',
  });
  expect(metadata.description).toBeUndefined();
  expect(metadata.computed).toBeUndefined();
});

test('parseMarkdown - treats an empty frontmatter description as missing', async () => {
  const { metadata } = await parseMarkdown({
    markdown: '---\ntitle: T\ndescription: ""\n---\nBody para.',
    path: 'a.md',
  });
  expect(metadata.description).toBe('Body para.');
  expect(metadata.computed).toEqual(['description']);
});

test('safeExtractDescription - returns null and logs when extract throws', () => {
  const throwingExtract = vi.fn(() => {
    throw new Error('extraction failed');
  });
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  const result = safeExtractDescription('some body', throwingExtract);

  expect(result).toBeNull();
  expect(warnSpy).toHaveBeenCalledWith(
    expect.stringContaining('Failed to extract description'),
  );
  warnSpy.mockRestore();
});

test('parseMarkdown - excludes frontmatter computed key from metadata', async () => {
  const { metadata } = await parseMarkdown({
    markdown:
      '---\ntitle: T\ndescription: Mine\ncomputed: ["description"]\n---\nBody.',
    path: 'a.md',
  });
  expect(metadata.description).toBe('Mine');
  expect(metadata.computed).toBeUndefined();
});

test('parseMarkdown - treats whitespace-only description as missing', async () => {
  const { metadata } = await parseMarkdown({
    markdown: '---\ntitle: T\ndescription: "   "\n---\nBody para.',
    path: 'a.md',
  });
  expect(metadata.description).toBe('Body para.');
  expect(metadata.computed).toEqual(['description']);
});

test('computeAppPath - _footer.md is an ordinary markdown page', () => {
  expect(computeAppPath('_footer.md')).toBe('/_footer');
  expect(computeAppPath('notes/_footer.md')).toBe('/notes/_footer');
});

test('computeAppPath - html files, including the reserved _footer.html and _navbar.html, have no app path', () => {
  expect(computeAppPath('_footer.html')).toBeNull();
  expect(computeAppPath('_navbar.html')).toBeNull();
  expect(computeAppPath('notes/page.html')).toBeNull();
});

test('computeAppPath - pages and assets are unchanged', () => {
  expect(computeAppPath('blog/my post.md')).toBe('/blog/my+post');
  expect(computeAppPath('README.md')).toBe('/');
  expect(computeAppPath('board.canvas')).toBe('/board');
  expect(computeAppPath('images/a.png')).toBeNull();
});

test('isMarkdownPage - markdown is processed as a page, html and assets are not', () => {
  expect(isMarkdownPage('a.md')).toBe(true);
  expect(isMarkdownPage('a.MDX')).toBe(true);
  expect(isMarkdownPage('_footer.md')).toBe(true);
  expect(isMarkdownPage('_footer.html')).toBe(false);
  expect(isMarkdownPage('_navbar.html')).toBe(false);
  expect(isMarkdownPage('custom.css')).toBe(false);
});

// handleMessage routing for the reserved root `_footer.html`: stored as a
// plain blob (no app_path/metadata), never parsed as a page or indexed. A root
// `_footer.md` is an ordinary markdown page.

function createRecordingSql() {
  const queries = [];
  let blob;
  const sql = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ text, values });
    if (text.startsWith('INSERT INTO "Blob"')) {
      blob = { app_path: values[3], sha: values[5] };
      return [{ id: 'blob-1' }];
    }
    if (text.startsWith('SELECT sha FROM "Blob"') && blob?.app_path) {
      return [blob];
    }
    return [];
  };
  return { sql, queries };
}

function createR2Storage(content, chunkSize = 64 * 1024) {
  const bytes =
    typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return {
    type: 'r2',
    client: {
      head: async () => ({ customMetadata: {} }),
      get: async () => {
        let offset = 0;
        return {
          size: bytes.length,
          arrayBuffer: async () => bytes.buffer,
          body: new ReadableStream({
            pull(controller) {
              if (offset >= bytes.length) return controller.close();
              controller.enqueue(bytes.slice(offset, offset + chunkSize));
              offset += chunkSize;
            },
          }),
        };
      },
    },
  };
}

function createTypesenseMock() {
  const calls = { upsert: 0, deleted: [] };
  const typesense = {
    upsertDocument: async () => {
      calls.upsert += 1;
    },
    deleteDocument: async (siteId, id) => {
      calls.deleted.push({ siteId, id });
    },
  };
  return { typesense, calls };
}

function putMessage(path) {
  return {
    body: {
      action: 'PutObject',
      object: { key: `site-1/main/raw/${path}` },
    },
    ack: vi.fn(),
    retry: vi.fn(),
    attempts: 1,
  };
}

test('handleMessage - root _footer.html is a plain non-page blob', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = putMessage('_footer.html');

  await handleMessage({
    msg,
    storage: createR2Storage(
      '<p class="text-sm">Made by <a href="/about">Acme</a> [[about]] #meta</p>',
    ),
    sql,
    typesense,
    env: {},
  });

  expect(msg.ack).toHaveBeenCalled();
  const insert = queries.find((q) => q.text.startsWith('INSERT INTO "Blob"'));
  expect(insert).toBeDefined();
  // values: id, site_id, path, app_path, extension, sha, size, metadata, permalink, ...
  expect(insert.values[2]).toBe('_footer.html');
  expect(insert.values[3]).toBeNull();
  expect(insert.values[4]).toBe('html');
  expect(insert.values[7]).toBeNull();
  expect(insert.values[8]).toBeNull();
  // No page processing: no link/tag rows, no search indexing.
  expect(queries.some((q) => q.text.includes('"Link"'))).toBe(false);
  expect(queries.some((q) => q.text.includes('"Tag"'))).toBe(false);
  expect(calls.upsert).toBe(0);
  expect(calls.deleted).toEqual([]);
});

test('handleMessage - a root _footer.md is an ordinary indexed page', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = putMessage('_footer.md');

  await handleMessage({
    msg,
    storage: createR2Storage('# Hi\n\nSee [[about]] #meta'),
    sql,
    typesense,
    env: {},
  });

  expect(msg.ack).toHaveBeenCalled();
  const insert = queries.find((q) => q.text.startsWith('INSERT INTO "Blob"'));
  expect(insert.values[3]).toBe('/_footer');
  expect(queries.some((q) => q.text.startsWith('INSERT INTO "Link"'))).toBe(
    true,
  );
  expect(calls.upsert).toBe(1);
  expect(calls.deleted).toEqual([]);
});

// Non-markdown files are hashed as a stream, so files over the 10 MiB the
// worker can buffer are stored, with the same git blob sha clients compute.
test('handleMessage - a file over 10 MiB is stored with its git sha and size', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const bytes = new Uint8Array(12 * 1024 * 1024).map((_, i) => i % 251);
  const msg = putMessage('video.mp4');

  await handleMessage({
    msg,
    storage: createR2Storage(bytes),
    sql,
    typesense,
    env: {},
  });

  expect(msg.ack).toHaveBeenCalled();
  const insert = queries.find((q) => q.text.startsWith('INSERT INTO "Blob"'));
  expect(insert.values[5]).toBe(await computeGitBlobSha(bytes));
  expect(insert.values[6]).toBe(bytes.length);
});

test('handleMessage - image dimensions survive a stream split mid-header', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const png = Uint8Array.from(atob(TINY_PNG_BASE64), (c) => c.charCodeAt(0));
  const msg = putMessage('tiny.png');

  await handleMessage({
    msg,
    storage: createR2Storage(png, 7),
    sql,
    typesense,
    env: {},
  });

  const insert = queries.find((q) => q.text.startsWith('INSERT INTO "Blob"'));
  expect(insert.values[5]).toBe(await computeGitBlobSha(png));
  expect([insert.values[9], insert.values[10]]).toEqual([1, 1]);
});

test('handleMessage - a draft page is stored and tagged but not searchable', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = putMessage('blog/wip.md');

  await handleMessage({
    msg,
    storage: createR2Storage('---\ndraft: true\ntags: [x]\n---\n# WIP'),
    sql,
    typesense,
    env: {},
  });

  expect(msg.ack).toHaveBeenCalled();
  expect(queries.some((q) => q.text.startsWith('INSERT INTO "Blob"'))).toBe(
    true,
  );
  expect(calls.upsert).toBe(0);
  // A page that became a draft loses its earlier search document
  expect(calls.deleted).toEqual([{ siteId: 'site-1', id: 'blob-1' }]);
});

// The app reads content only from `{siteId}/main/raw/`. Objects under any other
// prefix (left over from GitHub syncs that wrote under the git branch) must not
// touch Blob rows — deleting them would otherwise drop the live page's row,
// which is keyed by (siteId, path) only.
test('handleMessage - ignores DeleteObject under a non-main prefix', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = {
    body: {
      action: 'DeleteObject',
      object: { key: 'site-1/design-system-site/raw/README.md' },
    },
    ack: vi.fn(),
  };

  await handleMessage({ msg, storage: {}, sql, typesense, env: {} });

  expect(msg.ack).toHaveBeenCalled();
  expect(queries).toEqual([]);
  expect(calls.deleted).toEqual([]);
});

test('handleMessage - ignores PutObject under a non-main prefix', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = {
    body: {
      action: 'CopyObject',
      object: { key: 'site-1/feat-x/raw/page.md' },
    },
    ack: vi.fn(),
  };

  await handleMessage({
    msg,
    storage: createR2Storage('# Hi'),
    sql,
    typesense,
    env: {},
  });

  expect(msg.ack).toHaveBeenCalled();
  expect(queries).toEqual([]);
  expect(calls.upsert).toBe(0);
});

// One key that throws would make the queue redeliver its whole batch.
test.each([
  ['site-1/assets/logo-123.webp', []],
  ['_restricted/x', []],
  ['site-1/main/raw/', ['Invalid key format: site-1/main/raw/']],
])(
  'handleMessage - %j is acked untouched and reports %j',
  async (key, reported) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const { sql, queries } = createRecordingSql();
    const { typesense } = createTypesenseMock();
    const client = { head: vi.fn(), get: vi.fn() };
    const msg = {
      body: { action: 'PutObject', object: { key } },
      ack: vi.fn(),
      retry: vi.fn(),
    };

    await handleMessage({
      msg,
      storage: { type: 'r2', client },
      sql,
      typesense,
      env: { POSTHOG_KEY: 'k' },
    });

    expect(msg.ack).toHaveBeenCalledTimes(1);
    expect(msg.retry).not.toHaveBeenCalled();
    expect(client.head).not.toHaveBeenCalled();
    expect(client.get).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
    const events = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body).properties,
    );
    expect(events.map((e) => e.error_message)).toEqual(reported);
    for (const e of events) expect(e.source).toBe('worker_queue');
  },
);

// flowershow-hi1: invalid YAML frontmatter must not silently drop the page.

test.each([
  ['unquoted colon', '---\ntitle: foo: bar\n---\n# Hello\n\nBody text.'],
  ['unclosed quote', '---\ntitle: "unclosed\n---\n# Hello\n\nBody text.'],
  ['tab indentation', '---\ntitle: x\n\tdesc: y\n---\n# Hello\n\nBody text.'],
])(
  'parseMarkdown publishes a page with invalid frontmatter (%s) without it',
  async (_, markdown) => {
    const { metadata, body, shouldPublish, frontmatterError } =
      await parseMarkdown({ markdown, path: 'readme.md' });

    expect(shouldPublish).toBe(true);
    expect(metadata.title).toBe('Hello');
    expect(body).toBe('# Hello\n\nBody text.');
    expect(frontmatterError).toMatch(/^Invalid YAML frontmatter.*\(\d+:\d+\)$/);
  },
);

test('parseMarkdown publishes a page with JavaScript frontmatter without it', async () => {
  const { metadata, body, shouldPublish, frontmatterError } =
    await parseMarkdown({
      markdown: "---js\n{ title: 'From JS' }\n---\n# Hello\n\nBody text.",
      path: 'readme.md',
    });

  expect(shouldPublish).toBe(true);
  expect(metadata.title).toBe('Hello');
  expect(body).toBe('# Hello\n\nBody text.');
  expect(frontmatterError).toMatch(/JavaScript frontmatter is not supported$/);
});

test('parseMarkdown with invalid frontmatter still honours publish: false and draft: true', async () => {
  const hidden = await parseMarkdown({
    markdown: '---\npublish: false\ntitle: foo: bar\n---\n# Secret',
    path: 'secret.md',
  });
  expect(hidden.shouldPublish).toBe(false);
  expect(hidden.frontmatterError).toBeTruthy();

  const draft = await parseMarkdown({
    markdown: '---\ndraft: true\ntitle: foo: bar\n---\n# WIP',
    path: 'wip.md',
  });
  expect(draft.shouldPublish).toBe(true);
  expect(draft.metadata.draft).toBe(true);
});

// Each spelling must mean the same with and without another broken line.
const BROKEN = 'title: foo: bar';
const flagsOf = async (markdown) => {
  const { metadata, shouldPublish, frontmatterError } = await parseMarkdown({
    markdown,
    path: 'page.md',
  });
  return {
    publish: shouldPublish,
    draft: isDraft(metadata),
    broken: frontmatterError !== null,
  };
};

test.each([
  ['publish: false', false, false],
  ['publish: False', false, false],
  ['publish: FALSE', false, false],
  ['publish: false # wip', false, false],
  ['publish:   false  ', false, false],
  ['publish : false', false, false],
  ['publish:\tfalse', false, false],
  ['"publish": false', false, false],
  ["'publish': false", false, false],
  ['publish: !!bool false', false, false],
  ['publish:\n  false', false, false],
  ['draft: true', true, true],
  ['draft: True', true, true],
  ['draft: TRUE # later', true, true],
  ['draft: "true"', true, true],
  ["'draft': 'True'", true, true],
  // Not markers in valid YAML either
  ['publish: "false"', true, false],
  ['publish: no', true, false],
  ['publish: true', true, false],
  ['publish: fAlse', true, false],
  ['publish: false alarm', true, false],
  ['Publish: false', true, false],
  ['draft: false', true, false],
  ['draft: yes', true, false],
  ['draft: true story', true, false],
  ['meta:\n  publish: false\n  draft: true', true, false],
  ['note: |\n  publish: false\n  draft: true', true, false],
  ['# publish: false', true, false],
])(
  'parseMarkdown reads %j the same when another line is broken',
  async (lines, publish, draft) => {
    const valid = `---\ntitle: x\n${lines}\n---\n# Hi`;
    expect(await flagsOf(valid)).toEqual({ publish, draft, broken: false });
    const expected = { publish, draft, broken: true };
    expect(await flagsOf(`---\n${BROKEN}\n${lines}\n---\n# Hi`)).toEqual(
      expected,
    );
    expect(await flagsOf(`---\n${lines}\n${BROKEN}\n---\n# Hi`)).toEqual(
      expected,
    );
    const crlf = `---\n${BROKEN}\n${lines}\n---\n# Hi`.replaceAll('\n', '\r\n');
    expect(await flagsOf(crlf)).toEqual(expected);
  },
);

test.each([
  ['indented block', '---\n  title: a: b\n  publish: False\n---\n# Hi'],
  ['wrong indentation', '---\n  title: a\npublish: false\n---\n# Hi'],
  [
    'line after it wrongly indented',
    '---\npublish: false\n\tdesc: y\n---\n# Hi',
  ],
  [
    'stray line under it',
    '---\npublish: false\n  stray\ntitle: a: b\n---\n# Hi',
  ],
  ['given twice', '---\npublish: false\npublish: false\n---\n# Hi'],
  ['long closing line', '---\ntitle: a: b\npublish: False\n----\n# Hi'],
  ['never closed', '---\ntitle: My page\npublish: false\n\n# Hi\n\nText.'],
  [
    'never closed, after a list',
    '---\ntags:\n- a\npublish: False\n# Hi\n\nText.',
  ],
])(
  'parseMarkdown honours publish in a broken block (%s)',
  async (_, markdown) => {
    expect(await flagsOf(markdown)).toEqual({
      publish: false,
      draft: false,
      broken: true,
    });
  },
);

const BODY =
  'Set this:\n\ndraft: true\npublish: false\n\n```yaml\ndraft: true\npublish: false\n```\n';
test.each([
  ['broken block', `---\n${BROKEN}\n---\n# Hi\n\n${BODY}`],
  ['never closed', `---\n${BROKEN}\n\n# Hi\n\n${BODY}`],
  [
    'never closed, no blank line',
    `---\n${BROKEN}\n# Hi\ndraft: true\npublish: false\n`,
  ],
  [
    'never closed, text first',
    '---\nSome text\ndraft: true\npublish: false\n\n# Hi: a: b',
  ],
  ['starts with a line across the page', `---\n\n${BODY}`],
])(
  'parseMarkdown ignores publish and draft in the body (%s)',
  async (_, markdown) => {
    expect(await flagsOf(markdown)).toEqual({
      publish: true,
      draft: false,
      broken: true,
    });
  },
);

// Accepted in a broken block before each entry was read as YAML; still are.
test.each([
  [
    'no space after the colon',
    '---\ntitle: a: b\npublish:false\ndraft:true\n---\n# Hi',
  ],
  [
    'a line of dashes above',
    '---\ntitle: a: b\n----------\npublish: false\ndraft: true\n---\n# Hi',
  ],
  [
    'old line breaks',
    '---\ntitle: a: b\rpublish: false\rdraft: true\r\n---\n# Hi',
  ],
  [
    'text under it',
    '---\ntitle: a: b\npublish: false\n  more\ndraft: true\n  more\n---\n# Hi',
  ],
])(
  'parseMarkdown keeps reading publish and draft (%s)',
  async (_, markdown) => {
    expect(await flagsOf(markdown)).toEqual({
      publish: false,
      draft: true,
      broken: true,
    });
  },
);

const FENCE = '```yaml\npublish: False\ndraft: True\n```';
test.each([
  ['table below', `---\n${BROKEN}\n\n# Hi\n\n${FENCE}\n\na|b\n---|---\n1|2\n`],
  ['long rule below', `---\n${BROKEN}\n\n# Hi\n\n${FENCE}\n\n-----\n\nEnd`],
  ['rule below', `---\n${BROKEN}\n\n# Hi\n\n${FENCE}\n\n---\n\nEnd`],
  [
    'indented code',
    '---\n\n    publish: False\n    draft: True\n\nText: a: b\n\n---\n\nEnd',
  ],
  [
    'nested key',
    '---\n  title: a: b\nmeta:\n  publish: False\n  draft: True\n---\n# Hi',
  ],
  [
    'longer value',
    `---\n${BROKEN}\npublish: False\n  alarm\ndraft: True\n  story\n---\n# Hi`,
  ],
])(
  'parseMarkdown ignores what is not a publish or draft entry (%s)',
  async (_, markdown) => {
    expect(await flagsOf(markdown)).toEqual({
      publish: true,
      draft: false,
      broken: true,
    });
  },
);

test('parseMarkdown reads a block whose closing line is indented', async () => {
  const markdown = '---\ntitle: x\npublish: false\n ---\n# Hi\nText: a: b';
  expect((await flagsOf(markdown)).publish).toBe(false);
});

test.each(['título: x', 'og.title: x'])(
  'parseMarkdown reads a block that is never closed past %j',
  async (line) => {
    const markdown = `---\n${line}\npublish: False\n\n# Hi\n\nText.`;
    expect((await flagsOf(markdown)).publish).toBe(false);
  },
);

test('parseMarkdown reads a long broken block quickly', async () => {
  const markdown = `---\n${BROKEN}\n${'draft: true\n'.repeat(20000)}---\n# Hi`;
  const start = performance.now();
  expect((await flagsOf(markdown)).draft).toBe(true);
  // About 0.3 s on a laptop, 2 s on a busy CI machine.
  expect(performance.now() - start).toBeLessThan(10_000);
}, 15_000);

test('parseMarkdown with valid frontmatter has no frontmatterError', async () => {
  const { frontmatterError } = await parseMarkdown({
    markdown: '---\ntitle: "foo: bar"\n---\n# Hi',
    path: 'ok.md',
  });
  expect(frontmatterError).toBeNull();
});

test('handleMessage - invalid frontmatter publishes the page and records a file error', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = putMessage('README.md');
  const storage = createR2Storage(
    '---\ndescription: Publish: fast\n---\n# Readme\n\nHello.',
  );
  storage.client.head = async () => ({
    customMetadata: { 'publish-id': 'pub-1' },
  });

  await handleMessage({ msg, storage, sql, typesense, env: {} });

  expect(msg.ack).toHaveBeenCalled();
  const insert = queries.find((q) => q.text.startsWith('INSERT INTO "Blob"'));
  expect(insert.values[3]).toBe('/');
  expect(calls.upsert).toBe(1);
  const update = queries.find((q) => q.text.startsWith('UPDATE "PublishFile"'));
  expect(update.text).toContain("status = 'error'");
  expect(update.values[0]).toMatch(/^Invalid YAML frontmatter/);
});

// Cache purge as soon as a publish's last file is processed (flowershow-w5n)

afterEach(() => {
  vi.unstubAllGlobals();
});

const REVALIDATE_ENV = {
  NEXTJS_APP_URL: 'https://app.example',
  INTERNAL_API_SECRET: 's3cret',
};

function sqlWithPending(pending) {
  const queries = [];
  const sql = (strings) => {
    queries.push(strings.join('?').replace(/\s+/g, ' ').trim());
    return [{ count: String(pending) }];
  };
  return { sql, queries };
}

test('revalidateIfPublishDone - purges the site tag when no files are pending', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  const { sql } = sqlWithPending(0);

  await revalidateIfPublishDone({
    sql,
    env: REVALIDATE_ENV,
    siteId: 'site-1',
    publishId: 'pub-1',
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('https://app.example/api/internal/revalidate');
  expect(init.headers['x-internal-secret']).toBe('s3cret');
  expect(JSON.parse(init.body)).toEqual({ tags: ['site-1'] });
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

test('revalidateIfPublishDone - does nothing while other files are still uploading', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const { sql } = sqlWithPending(2);

  await revalidateIfPublishDone({
    sql,
    env: REVALIDATE_ENV,
    siteId: 'site-1',
    publishId: 'pub-1',
  });

  expect(fetchMock).not.toHaveBeenCalled();
});

test('revalidateIfPublishDone - skips legacy uploads without a publish id and never throws', async () => {
  const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
  vi.stubGlobal('fetch', fetchMock);
  const { sql, queries } = sqlWithPending(0);

  await revalidateIfPublishDone({
    sql,
    env: REVALIDATE_ENV,
    siteId: 'site-1',
    publishId: null,
  });
  expect(queries).toHaveLength(0);

  await expect(
    revalidateIfPublishDone({
      sql,
      env: REVALIDATE_ENV,
      siteId: 'site-1',
      publishId: 'pub-1',
    }),
  ).resolves.toBeUndefined();
});

test('revalidateIfPublishDone - a timed-out revalidate is swallowed', async () => {
  const timeout = new DOMException('The operation timed out', 'TimeoutError');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeout));
  const { sql } = sqlWithPending(0);

  await expect(
    revalidateIfPublishDone({
      sql,
      env: REVALIDATE_ENV,
      siteId: 'site-1',
      publishId: 'pub-1',
    }),
  ).resolves.toBeUndefined();
});

function publishSql(pending) {
  const { sql: base, queries } = createRecordingSql();
  const sql = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT COUNT(*)')) {
      queries.push({ text, values });
      return [{ count: String(pending) }];
    }
    return base(strings, ...values);
  };
  return { sql, queries };
}

function publishStorage(content) {
  const storage = createR2Storage(content);
  storage.client.head = async () => ({
    customMetadata: { 'publish-id': 'pub-1' },
  });
  return storage;
}

test('handleMessage - revalidates after marking the file success, then acks', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  const { sql, queries } = publishSql(0);
  const msg = putMessage('a.md');

  await handleMessage({
    msg,
    storage: publishStorage('# A'),
    sql,
    typesense: createTypesenseMock().typesense,
    env: REVALIDATE_ENV,
  });

  const successIdx = queries.findIndex(
    (q) =>
      q.text.startsWith('UPDATE "PublishFile"') &&
      q.text.includes("status = 'success'"),
  );
  const countIdx = queries.findIndex((q) => q.text.startsWith('SELECT COUNT'));
  expect(successIdx).toBeGreaterThanOrEqual(0);
  expect(countIdx).toBeGreaterThan(successIdx);
  expect(queries[countIdx].values).toEqual(['pub-1']);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(msg.ack).toHaveBeenCalled();
});

test('handleMessage - revalidates on the non-markdown path', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  const { sql } = publishSql(0);
  const msg = putMessage('custom.css');

  await handleMessage({
    msg,
    storage: publishStorage('body{}'),
    sql,
    typesense: createTypesenseMock().typesense,
    env: REVALIDATE_ENV,
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(msg.ack).toHaveBeenCalled();
});

test('handleMessage - a revalidate failure still acks the message', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('hang')));
  const { sql } = publishSql(0);
  const msg = putMessage('a.md');

  await handleMessage({
    msg,
    storage: publishStorage('# A'),
    sql,
    typesense: createTypesenseMock().typesense,
    env: REVALIDATE_ENV,
  });

  expect(msg.ack).toHaveBeenCalled();
});

test('handleMessage - revalidates even when the last markdown file errors', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  const { sql } = publishSql(0);
  const storage = publishStorage('# A');
  storage.client.get = async () => {
    throw new Error('r2 read failed');
  };
  const msg = { ...putMessage('a.md'), attempts: 4 }; // the last try

  await handleMessage({
    msg,
    storage,
    sql,
    typesense: createTypesenseMock().typesense,
    env: REVALIDATE_ENV,
  });

  expect(fetchMock).toHaveBeenCalledTimes(1);
});

// Word documents (flowershow-eiz): the consumer only routes a .docx to the
// DocConversionWorkflow; derived objects never reach the Blob table.

test('handleMessage - a derived key is acked without parsing or DB writes', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense, calls } = createTypesenseMock();
  const msg = {
    body: {
      action: 'PutObject',
      object: { key: 'site-1/main/derived/report.docx/abc/index.md' },
    },
    ack: vi.fn(),
  };

  await handleMessage({ msg, storage: {}, sql, typesense, env: {} });

  expect(msg.ack).toHaveBeenCalled();
  expect(queries).toEqual([]);
  expect(calls.upsert).toBe(0);
});

test("handleMessage - a docx PutObject starts one conversion workflow with the file's git sha", async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const bytes = new TextEncoder().encode('pretend docx bytes');
  const storage = createR2Storage(bytes);
  storage.client.head = async () => ({
    customMetadata: { 'publish-id': 'pub-1' },
  });
  const create = vi.fn().mockResolvedValue({ id: 'x' });
  const msg = putMessage('My Notes/Q3 Report.docx');

  await handleMessage({
    msg,
    storage,
    sql,
    typesense,
    env: { DOC_CONVERSION_WORKFLOW: { create } },
  });

  expect(msg.ack).toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
  const [{ id, params }] = create.mock.calls[0];
  expect(id).toMatch(/^[0-9a-f]{40}$/);
  expect(params).toEqual({
    siteId: 'site-1',
    path: 'My Notes/Q3 Report.docx',
    sha: await computeGitBlobSha(bytes),
    size: bytes.length,
    publishId: 'pub-1',
  });
  expect(queries.some((q) => q.text.startsWith('INSERT INTO "Blob"'))).toBe(
    false,
  );
  expect(queries.some((q) => q.text.startsWith('UPDATE "PublishFile"'))).toBe(
    false,
  );
});

test('handleMessage - a duplicate workflow id is not an error', async () => {
  const { sql } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const create = vi
    .fn()
    .mockRejectedValue(
      new Error('instance.already_exists: Instance already exists'),
    );
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('fetch', fetchMock);
  const msg = putMessage('report.DOCX');

  await handleMessage({
    msg,
    storage: createR2Storage('docx'),
    sql,
    typesense,
    env: { DOC_CONVERSION_WORKFLOW: { create }, POSTHOG_KEY: 'k' },
  });

  expect(create).toHaveBeenCalledTimes(1);
  expect(msg.ack).toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('handleMessage - a docx deleted before it was read is acked without a workflow', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const storage = createR2Storage('docx');
  storage.client.get = async () => null;
  const create = vi.fn();
  const msg = putMessage('report.docx');

  await handleMessage({
    msg,
    storage,
    sql,
    typesense,
    env: { DOC_CONVERSION_WORKFLOW: { create } },
  });

  expect(msg.ack).toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(queries).toEqual([]);
});

test('handleMessage - a workflow that never starts sets the PublishFile error after the last try', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const create = vi.fn().mockRejectedValue(new Error('workflows down'));
  const msg = { ...putMessage('report.docx'), attempts: 4 };
  const storage = createR2Storage('docx');
  storage.client.head = async () => ({
    customMetadata: { 'publish-id': 'pub-1' },
  });

  await handleMessage({
    msg,
    storage,
    sql,
    typesense,
    env: { DOC_CONVERSION_WORKFLOW: { create } },
  });

  expect(msg.retry).not.toHaveBeenCalled();
  const update = queries.find((q) => q.text.startsWith('UPDATE "PublishFile"'));
  expect(update.text).toContain("status = 'error'");
  expect(update.values).toEqual([
    'Could not start converting this Word document.',
    'pub-1',
    'report.docx',
  ]);
});

test('handleMessage - an already_exists workflow id is not an error', async () => {
  const { sql, queries } = createRecordingSql();
  const create = vi
    .fn()
    .mockRejectedValue(new Error('instance.already_exists'));
  const msg = putMessage('report.docx');

  await handleMessage({
    msg,
    storage: createR2Storage('docx'),
    sql,
    typesense: createTypesenseMock().typesense,
    env: { DOC_CONVERSION_WORKFLOW: { create } },
  });

  expect(msg.ack).toHaveBeenCalled();
  expect(queries.some((q) => q.text.startsWith('UPDATE "PublishFile"'))).toBe(
    false,
  );
});

test('handleMessage - the same bytes in a new publish start a new workflow; a redelivery does not', async () => {
  const create = vi.fn().mockResolvedValue({ id: 'x' });
  const run = async (publishId) => {
    const storage = createR2Storage('same docx bytes');
    storage.client.head = async () => ({
      customMetadata: { 'publish-id': publishId },
    });
    await handleMessage({
      msg: putMessage('report.docx'),
      storage,
      sql: createRecordingSql().sql,
      typesense: createTypesenseMock().typesense,
      env: { DOC_CONVERSION_WORKFLOW: { create } },
    });
  };

  await run('pub-1');
  await run('pub-1');
  await run('pub-2');

  const ids = create.mock.calls.map(([{ id }]) => id);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[0]);
});

test('handleMessage - deleting a docx removes its derived folder even without a Blob row', async () => {
  const { sql } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const listed = [];
  const deleted = [];
  const storage = {
    type: 'r2',
    client: {
      head: async () => null,
      list: async ({ prefix }) => {
        listed.push(prefix);
        return {
          objects: [{ key: `${prefix}abc/index.md` }],
          truncated: false,
        };
      },
      delete: async (keys) => {
        deleted.push(keys);
      },
    },
  };
  const msg = {
    body: {
      action: 'DeleteObject',
      object: { key: 'site-1/main/raw/My Notes/report.docx' },
    },
    ack: vi.fn(),
  };

  await handleMessage({ msg, storage, sql, typesense, env: {} });

  expect(listed).toEqual(['site-1/main/derived/My Notes/report.docx/']);
  expect(deleted).toEqual([
    ['site-1/main/derived/My Notes/report.docx/abc/index.md'],
  ]);
});

test('computeAppPath - a docx gets a page slug', () => {
  expect(computeAppPath('Q3 Report.docx')).toBe('/Q3+Report');
});

test('handleMessage - a .pdf is stored as a page with its file-name title and starts text extraction', async () => {
  const { sql, queries } = createRecordingSql();
  const { typesense } = createTypesenseMock();
  const create = vi.fn().mockResolvedValue({ id: 'x' });
  const msg = putMessage('Q3_report.pdf');

  await handleMessage({
    msg,
    storage: createR2Storage('%PDF-1.4 fake'),
    sql,
    typesense,
    env: { DOC_CONVERSION_WORKFLOW: { create } },
  });

  expect(msg.ack).toHaveBeenCalled();
  const insert = queries.find((q) => q.text.startsWith('INSERT INTO "Blob"'));
  expect(insert.values[2]).toBe('Q3_report.pdf');
  expect(insert.values[3]).toBe('/Q3_report');
  expect(insert.values[7]).toEqual({ title: 'Q3 report' });
  expect(create.mock.calls[0][0].params.kind).toBe('pdf-text');
});

test('handleMessage - a canvas demotes a PDF at the same address', async () => {
  const { sql, queries } = createRecordingSql();
  const baseSql = sql;
  const wrapped = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT id, path FROM "Blob"')) {
      queries.push({ text, values });
      return [{ id: 'pdf-1', path: 'x.pdf' }];
    }
    return baseSql(strings, ...values);
  };
  const { typesense, calls } = createTypesenseMock();
  const msg = putMessage('x.canvas');

  await handleMessage({
    msg,
    storage: createR2Storage('{"nodes":[],"edges":[]}'),
    sql: wrapped,
    typesense,
    env: {},
  });

  const demote = queries.find((q) => q.text.startsWith('UPDATE "Blob"'));
  expect(demote.text).toContain('app_path = NULL, metadata = NULL');
  expect(demote.values).toEqual(['pdf-1']);
  expect(calls.deleted).toContainEqual({ siteId: 'site-1', id: 'pdf-1' });
});

test('handleMessage - a published Markdown page demotes a PDF at the same address', async () => {
  const { sql, queries } = createRecordingSql();
  const baseSql = sql;
  const wrapped = (strings, ...values) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT id, path FROM "Blob"')) {
      queries.push({ text, values });
      return [{ id: 'pdf-1', path: 'report.pdf' }];
    }
    return baseSql(strings, ...values);
  };
  const { typesense, calls } = createTypesenseMock();
  const msg = putMessage('report.md');

  await handleMessage({
    msg,
    storage: createR2Storage('# Report\n\nBody'),
    sql: wrapped,
    typesense,
    env: {},
  });

  const demote = queries.find((q) => q.text.startsWith('UPDATE "Blob"'));
  expect(demote.text).toContain('app_path = NULL, metadata = NULL');
  expect(demote.values).toEqual(['pdf-1']);
  expect(calls.deleted).toContainEqual({ siteId: 'site-1', id: 'pdf-1' });
});

// flowershow-ky9t: a file whose processing failed was acked and never retried.
describe('handleMessage - failed files are retried', () => {
  /** SQL whose Blob write fails `failures` times, like a database blip. */
  function createFlakySql(failures) {
    const { sql, queries } = createRecordingSql();
    let left = failures;
    const flaky = (strings, ...values) => {
      if (strings.join('?').includes('INSERT INTO "Blob"') && left-- > 0) {
        return Promise.reject(new Error('connection lost'));
      }
      return sql(strings, ...values);
    };
    return { sql: flaky, queries };
  }
  const storageFor = () => {
    const storage = createR2Storage('# Hi');
    storage.client.head = async () => ({
      customMetadata: { 'publish-id': 'pub-1' },
    });
    return storage;
  };
  const statusUpdates = (queries) =>
    queries.filter((q) => q.text.startsWith('UPDATE "PublishFile"'));
  const deliver = (sql, path, attempts) => {
    const msg = { ...putMessage(path), attempts };
    const create = vi.fn();
    return handleMessage({
      msg,
      storage: storageFor(),
      sql,
      typesense: createTypesenseMock().typesense,
      env: { DOC_CONVERSION_WORKFLOW: { create } },
    }).then(() => msg);
  };

  test.each(['page.md', 'custom.css', 'data.csv'])(
    '%s: retried without an error status, then succeeds',
    async (path) => {
      const { sql, queries } = createFlakySql(1);

      const first = await deliver(sql, path, 1);
      expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 5 });
      expect(first.ack).not.toHaveBeenCalled();
      expect(statusUpdates(queries)).toEqual([]);

      const second = await deliver(sql, path, 2);
      expect(second.ack).toHaveBeenCalled();
      expect(second.retry).not.toHaveBeenCalled();
      expect(statusUpdates(queries).at(-1).text).toContain("'success'");
    },
  );

  test.each(['page.md', 'custom.css', 'data.csv'])(
    '%s: after the last try the file is marked as failed',
    async (path) => {
      const { sql, queries } = createFlakySql(9);
      const msg = await deliver(sql, path, 4);
      expect(msg.retry).not.toHaveBeenCalled();
      expect(msg.ack).toHaveBeenCalled();
      expect(statusUpdates(queries)).toHaveLength(1);
      expect(statusUpdates(queries)[0].text).toContain("status = 'error'");
    },
  );

  test('a Word document whose conversion cannot start is retried', async () => {
    const { sql, queries } = createRecordingSql();
    const msg = putMessage('report.docx');
    const create = vi.fn().mockRejectedValue(new Error('workflows down'));
    await handleMessage({
      msg,
      storage: storageFor(),
      sql,
      typesense: createTypesenseMock().typesense,
      env: { DOC_CONVERSION_WORKFLOW: { create } },
    });
    expect(msg.retry).toHaveBeenCalled();
    expect(statusUpdates(queries)).toEqual([]);
  });

  /** Delivers `path`; `storage` and `sql` default to working ones. */
  const run = async ({ path, attempts = 1, action = 'PutObject', ...over }) => {
    const { sql, queries } = createRecordingSql();
    const { typesense, calls } = createTypesenseMock();
    const msg = { ...putMessage(path), attempts };
    msg.body.action = action;
    const storage = over.storage ?? storageFor();
    await handleMessage({
      msg,
      storage,
      sql: over.sql ?? sql,
      typesense,
      env: {},
    });
    return { msg, queries, calls };
  };

  test('the database still down on the last try: no throw, message done', async () => {
    const down = () => Promise.reject(new Error('connection lost'));
    const { msg } = await run({ path: 'page.md', attempts: 4, sql: down });
    expect(msg.ack).toHaveBeenCalled();
    expect(msg.retry).not.toHaveBeenCalled();
  });

  test('storage failing on the first look at the file is retried', async () => {
    const storage = storageFor();
    storage.client.head = async () => {
      throw new Error('r2 down');
    };
    const { msg } = await run({ path: 'page.md', storage });
    expect(msg.retry).toHaveBeenCalledWith({ delaySeconds: 5 });
  });

  test('a file deleted before it was read is done, with no row written', async () => {
    const storage = storageFor();
    storage.client.head = async () => null;
    const { msg, queries } = await run({ path: 'page.md', storage });
    expect(msg.ack).toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  test('data Postgres rejects is an error at once', async () => {
    const { sql, queries } = createRecordingSql();
    const rejecting = (strings, ...values) =>
      strings.join('').includes('INSERT INTO "Blob"')
        ? Promise.reject(
            Object.assign(new Error('bad text'), { code: '22021' }),
          )
        : sql(strings, ...values);
    const { msg } = await run({ path: 'page.md', sql: rejecting });
    expect(msg.retry).not.toHaveBeenCalled();
    expect(statusUpdates(queries)[0].text).toContain("status = 'error'");
  });

  test('a retried CSV is added to search even when its row was stored before', async () => {
    const { sql } = createRecordingSql();
    const first = await run({ path: 'data.csv' });
    const sha = first.queries.find((q) =>
      q.text.startsWith('INSERT INTO "Blob"'),
    ).values[5];
    const stored = (strings, ...values) =>
      strings.join('').includes('SELECT id, sha, metadata')
        ? [{ id: 'blob-1', sha, metadata: { title: 'data' } }]
        : sql(strings, ...values);
    const unchanged = await run({ path: 'data.csv', sql: stored });
    expect(unchanged.calls.upsert).toBe(0);
    const retried = await run({ path: 'data.csv', attempts: 2, sql: stored });
    expect(retried.calls.upsert).toBe(1);
  });

  test('a retried PDF gets its text extracted again', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'x' });
    for (const attempts of [1, 1, 2]) {
      await handleMessage({
        msg: { ...putMessage('report.pdf'), attempts },
        storage: storageFor(),
        sql: createRecordingSql().sql,
        typesense: createTypesenseMock().typesense,
        env: { DOC_CONVERSION_WORKFLOW: { create } },
      });
    }
    const [first, again, retry] = create.mock.calls.map(([c]) => c.id);
    expect(again).toBe(first);
    expect(retry).not.toBe(first);
  });

  test('publish: false settles the file before deleting it, and retries a failed delete', async () => {
    const storage = createR2Storage('---\npublish: false\n---\n# Hi');
    storage.client.head = async () => ({
      customMetadata: { 'publish-id': 'pub-1' },
    });
    storage.client.delete = async () => {
      throw new Error('r2 down');
    };
    const { msg, queries } = await run({ path: 'page.md', storage });
    expect(statusUpdates(queries)[0].text).toContain("'success'");
    expect(msg.retry).toHaveBeenCalled();
  });

  test('a delete is retried when the database is unreachable', async () => {
    const storage = storageFor();
    storage.client.head = async () => null;
    const { msg } = await run({
      path: 'page.md',
      action: 'DeleteObject',
      storage,
      sql: () => Promise.reject(new Error('connection lost')),
    });
    expect(msg.retry).toHaveBeenCalled();
  });

  test('a late delete keeps a page that was published again', async () => {
    const { msg, queries } = await run({
      path: 'page.md',
      action: 'DeleteObject',
      attempts: 2,
    });
    expect(msg.ack).toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  test('there is one delay per max_retries in the wrangler config', () => {
    const retries = [...wranglerConfig.matchAll(/max_retries = (\d+)/g)].map(
      (m) => Number(m[1]),
    );
    expect(retries.length).toBeGreaterThan(0);
    for (const n of retries) expect(n).toBe(RETRY_DELAYS.length);
  });
});
