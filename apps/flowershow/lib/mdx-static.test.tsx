import { serialize } from 'next-mdx-remote-client/serialize';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { getMdxOptions } from './markdown';
import { rehypeStaticCopy, renderStaticMdx } from './mdx-static';

const marker = globalThis as unknown as { evaluated?: boolean };
afterEach(() => {
  delete marker.evaluated;
});

/** The page through the real MDX pipeline; null when there is no static version. */
async function staticHtml(source: string): Promise<string | null> {
  const options = getMdxOptions({
    files: [],
    filePath: 'page.mdx',
    siteHostname: 'example.com',
  }) as any;
  let tree: unknown = null;
  options.mdxOptions.rehypePlugins.push(
    rehypeStaticCopy((copy) => {
      tree = copy;
    }),
  );
  const result = await serialize({ source, options });
  if ('error' in result) throw result.error;
  return tree ? renderToStaticMarkup(renderStaticMdx(tree)) : null;
}

it('keeps Markdown, HTML and what components wrap', async () => {
  const html = await staticHtml(`
# Title

Some **bold** text, {"a literal"} and [a link](https://example.com).

- [x] done

<div className="note" style={{ color: accent, marginTop: -8 }}>In a div</div>

<Card title="x">Wrapped *text*</Card>

| a | b |
| - | - |
| 1 | 2 |
`);
  for (const part of [
    'Title',
    '<strong>bold</strong>',
    'a literal',
    'href="https://example.com"',
    'type="checkbox"',
    'class="note"',
    'margin-top:-8px',
    'In a div',
    'Wrapped <em>text</em>',
    '<td>2</td>',
  ]) {
    expect(html).toContain(part);
  }
});

it('runs nothing from the page', async () => {
  const html = await staticHtml(`
export const secret = (globalThis.evaluated = true) && 'exported';

Before {(globalThis.evaluated = true) && 'computed'} {secret} after

<p title={(globalThis.evaluated = true) && 'attribute'}>Paragraph</p>

<Chart data={(() => { globalThis.evaluated = true; return []; })()} />
`);
  expect(marker.evaluated).toBeUndefined();
  expect(html).toContain('Before');
  expect(html).toContain('Paragraph');
  expect(html).not.toMatch(/exported|computed|attribute/);
});

it.each([
  ['a script', '<script>{"alert(1)"}</script>', 'alert'],
  ['a handler', '<button onClick="alert(1)">x</button>', 'alert'],
  ['a handler on a kept element', '<p onClick="alert(1)">x</p>', 'alert'],
  [
    'raw HTML',
    '<p dangerouslySetInnerHTML={{ __html: "<b>raw</b>" }} />',
    'raw',
  ],
  ['a javascript: link', 'An <a href="javascript:alert(1)">x</a>', 'alert'],
  ['a disguised one', 'An <a href="java\tscript:alert(1)">x</a>', 'alert'],
  ['a frame', '<iframe src="https://example.com" />', 'iframe'],
  ['a hidden element', '<p hidden>secret</p>', 'secret'],
  ['one that may be hidden', '<p hidden={x}>secret</p>', 'secret'],
  [
    'one with unknown display',
    '<p style={{ display: x }}>secret</p>',
    'secret',
  ],
  ['one with unknown attributes', '<p {...x}>secret</p>', 'secret'],
])('leaves out %s', async (_, source, absent) => {
  expect(await staticHtml(`Kept\n\n${source}`)).toContain('Kept');
  expect(await staticHtml(`Kept\n\n${source}`)).not.toContain(absent);
});

it('does not pass ref and key on to React', async () => {
  expect(await staticHtml('<p ref="r" key="k">Text</p>')).toBe('<p>Text</p>');
});

it('gives up when the HTML parser multiplies elements', async () => {
  const element = (tagName: string, children: any[], id?: string) => ({
    type: 'element',
    tagName,
    properties: id ? { id } : {},
    children,
  });
  // The first <p> closes the outer one, and each repeats the open <b>s.
  let nested = Array.from({ length: 200 }, () =>
    element('p', [{ type: 'text', value: 'x' }]),
  );
  for (let i = 0; i < 200; i++) nested = [element('b', nested, `b${i}`)];
  const tree = { type: 'root', children: [element('p', nested)] };
  expect(() => renderStaticMdx(tree)).toThrow('Too large');
});

it('gives only Markdown code blocks a copy button, as in the browser', async () => {
  const html = await staticHtml(
    '<pre className="mine">{`a\nb`}</pre>\n\n```\nfenced\n```',
  );
  expect(html).toContain('<pre class="mine">a\nb</pre>');
  expect(html!.match(/pre-copy-button/g)).toHaveLength(1);
});

it('keeps the fill rule of an icon', async () => {
  const html = await staticHtml(
    '<svg viewBox="0 0 9 9"><path fillRule="evenodd" clipRule="evenodd" d="M0 0" /></svg>',
  );
  expect(html).toContain('fill-rule="evenodd" clip-rule="evenodd"');
});

it('renders elements that can have no content', async () => {
  const html = await staticHtml(
    'Kept\n\n<svg><input disabled>x</input></svg>\n\n<svg viewBox="0 0 9 9"><path strokeLinecap="round" d="M0 0" /></svg>',
  );
  expect(html).toContain('Kept');
  expect(html).toContain('<svg viewBox="0 0 9 9"><path stroke-linecap="round"');
});

it('makes HTML that a browser leaves as it is', async () => {
  const html = await staticHtml(
    '<table><tr><td>cell</td></tr></table>\n\n<p>one <div>two</div></p>',
  );
  const parsed = document.createElement('div');
  parsed.innerHTML = html!;
  expect(parsed.innerHTML).toBe(html);
});

it.each([
  ['text', [{ type: 'text', value: 'x'.repeat(300_001) }]],
  ['elements', Array(100_001).fill({ type: 'text', value: '' })],
])('gives up on a page with too much %s', (_, children) => {
  const onTree = vi.fn();
  rehypeStaticCopy(onTree)()({ type: 'root', children });
  expect(onTree.mock.calls).toEqual([[null]]);
});
