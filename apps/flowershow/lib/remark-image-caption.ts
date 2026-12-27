import type { Blockquote, Root } from 'mdast';
import { visit } from 'unist-util-visit';

/** `[!caption]` at the start of a blockquote, with an optional fold sign. */
const MARKER = /^\[!caption\][+-]?[ \t]*/i;

const MEDIA_TAGS = new Set(['img', 'video', 'iframe', 'audio', 'div']);
const MEDIA_HTML = /^<img\b[^>]*>$/i;
/** `![](youtube-url)` only becomes a video on a line of its own. */
const YOUTUBE_URL = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i;

/**
 * An image or other media: Markdown, `![[…]]` embed, linked, or a raw `<img>`.
 * Other raw HTML has a closing tag, parsed as a separate node, which would take
 * the caption inside the element.
 */
function isMedia(node: any): boolean {
  if (node.type === 'image') return !YOUTUBE_URL.test(node.url);
  // `![[note]]` is an embed too, but renders as a link: not media
  if (node.type === 'embed') return MEDIA_TAGS.has(node.data?.hName);
  if (node.type === 'html') return MEDIA_HTML.test(node.value);
  if (node.type === 'link') {
    return node.children.length === 1 && isMedia(node.children[0]);
  }
  return false;
}

const isSpace = (node: any) =>
  node.type === 'break' || (node.type === 'text' && node.value.trim() === '');

/** Inline content after the marker, split at the end of its first line. */
function splitFirstLine(nodes: any[]): [title: any[], rest: any[]] {
  for (const [i, node] of nodes.entries()) {
    if (node.type === 'break') {
      return [nodes.slice(0, i), nodes.slice(i + 1)];
    }
    const newline = node.type === 'text' ? node.value.indexOf('\n') : -1;
    if (newline >= 0) {
      const before = node.value.slice(0, newline);
      const after = node.value.slice(newline + 1);
      return [
        [...nodes.slice(0, i), ...(before ? [{ ...node, value: before }] : [])],
        [...(after ? [{ ...node, value: after }] : []), ...nodes.slice(i + 1)],
      ];
    }
  }
  return [nodes, []];
}

/** Splits leading media (and the space between) from what follows. */
function takeMedia(nodes: any[]): [media: any[], rest: any[]] {
  let i = 0;
  while (i < nodes.length && (isMedia(nodes[i]) || isSpace(nodes[i]))) i++;
  const rest = nodes.slice(i);
  // The line break after the image is not part of the caption
  if (i > 0 && rest[0]?.type === 'text') {
    rest[0] = { ...rest[0], value: rest[0].value.trimStart() };
  }
  return [nodes.slice(0, i).filter(isMedia), rest];
}

/** The figure's media and caption, or null if this is not a captioned image. */
function parseCaption(quote: Blockquote) {
  const [first, ...others] = quote.children as any[];
  if (first?.type !== 'paragraph') return null;
  const lead = first.children[0];
  if (lead?.type !== 'text' || !MARKER.test(lead.value)) return null;

  const inline = [
    { ...lead, value: lead.value.replace(MARKER, '') },
    ...first.children.slice(1),
  ];
  // The image may sit on the marker line itself; otherwise that line's text is
  // the start of the caption (`> [!caption] A title`)
  let [media, rest] = takeMedia(inline);
  let title: any[] = [];
  if (media.length === 0) {
    const [line, below] = splitFirstLine(inline);
    title = line.filter((n) => !(isSpace(n) && line.length === 1));
    [media, rest] = takeMedia(below);
  }

  // Images in following paragraphs (a blank `>` line between) join the figure
  const blocks = [...others];
  while (rest.length === 0 && blocks[0]?.type === 'paragraph') {
    const [more, after] = takeMedia(blocks[0].children);
    if (more.length === 0) break;
    media.push(...more);
    rest = after;
    blocks.shift();
  }
  if (media.length === 0) return null;

  const separator =
    title.length && rest.length ? [{ type: 'text', value: ' ' }] : [];
  const captionInline = [...title, ...separator, ...rest];
  return { media, captionInline, blocks };
}

/**
 * `> [!caption]` around an image makes it a figure with a visible caption.
 * Runs before remark-callout, which would otherwise draw a callout box; a
 * `[!caption]` without a leading image is left for it to do so.
 */
export default function remarkImageCaption() {
  return (tree: Root) => {
    visit(tree, 'blockquote', (quote: Blockquote) => {
      const parsed = parseCaption(quote);
      if (!parsed) return;
      const { media, captionInline, blocks } = parsed;

      // One paragraph of caption needs no <p> inside <figcaption>
      const only =
        captionInline.length === 0 &&
        blocks.length === 1 &&
        blocks[0].type === 'paragraph';
      const inline = only ? blocks[0].children : captionInline;
      const captionBlocks = only
        ? []
        : [
            ...(captionInline.length && blocks.length
              ? [{ type: 'paragraph', children: captionInline }]
              : []),
            ...blocks,
          ];
      const children =
        captionBlocks.length > 0 ? captionBlocks : (inline as any[]);

      const caption = children.length
        ? [
            {
              type: 'paragraph',
              data: {
                hName: 'figcaption',
                hProperties: { className: ['image-figure-caption'] },
              },
              children,
            },
          ]
        : [];

      quote.children = [...media, ...caption] as Blockquote['children'];
      quote.data = {
        ...quote.data,
        hName: 'figure',
        hProperties: { className: ['image-figure'] },
      } as Blockquote['data'];
    });
  };
}
