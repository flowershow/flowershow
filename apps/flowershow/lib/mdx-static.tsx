import { toJsxRuntime } from 'hast-util-to-jsx-runtime';
import type { ReactElement } from 'react';
import * as runtime from 'react/jsx-runtime';
import rehypeRaw from 'rehype-raw';
import { unified } from 'unified';
import FsImage from '@/components/public/mdx/fs-image';
import Pre from '@/components/public/mdx/pre';
import type { ImageDimensionsMap } from './image-dimensions';
import rehypeInjectImageDimensions from './rehype-inject-image-dimensions';
import { JSX_IMAGE_COMPONENT } from './rehype-zoomable-jsx-images';

/**
 * A static version of an MDX page: the text and elements that can be read from
 * the syntax tree. NOTHING IS EVALUATED. An MDX page is a program written by a
 * stranger, so only the reader's browser may run it (see mdx-client.tsx).
 * Readers without JavaScript, such as search engines and AI agents, get this.
 */

// Over either limit the page gets no static version, as before.
/** Each node counts as many times as it is levels deep. */
const MAX_WORK = 100_000;
const MAX_CHARS = 300_000;

/** Anything not listed is left out, with its content. */
const TAGS = new Set(
  (
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup ' +
    'dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input ins ' +
    'kbd li main mark nav ol p picture pre q rp rt ruby s samp section small span strong sub summary sup ' +
    'table tbody td tfoot th thead time tr u ul var wbr ' +
    // KaTeX, and the icons Flowershow adds
    'svg g path line rect circle math semantics annotation mrow mi mo mn ms mtext mspace mfrac msqrt mroot ' +
    'msub msup msubsup munder mover munderover mtable mtr mtd mstyle mpadded mphantom menclose'
  ).split(' '),
);

/** Tells a `<pre>` the author wrote from a Markdown code block. */
const JSX_MARK = 'data-static-jsx';

const VOID = new Set(['br', 'col', 'hr', 'img', 'input', 'wbr']);

/** React's names, and the HTML parser's where they differ. Not `ref`, `key`, `dangerouslySetInnerHTML` or `on…` handlers. */
const ATTRIBUTES = new Set(
  (
    'align alt checked cite className colSpan dateTime dir disabled headers height href id lang open rel reversed role ' +
    'rowSpan scope span src start target title type value width ' +
    'viewBox d fill fillRule clipRule stroke strokeWidth strokeLinecap strokeLinejoin strokeLineCap strokeLineJoin preserveAspectRatio points x y x1 x2 y1 y2 ' +
    'cx cy r rx ry transform xmlns display encoding mathvariant stretchy fence separator'
  ).split(' '),
);
const RENAMED: Record<string, string> = { class: 'className' };
const URL_ATTRIBUTES = new Set(['href', 'src', 'cite']);

/** CSS numbers that aren't pixels. */
const UNITLESS = new Set(
  'flex flexGrow flexShrink fontWeight lineClamp lineHeight opacity order orphans widows zIndex zoom'.split(
    ' ',
  ),
);

type Literal = string | number | boolean | null | { [key: string]: Literal };
type Node = {
  type: string;
  name?: string | null;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  attributes?: any[];
  children?: Node[];
  data?: { estree?: { body: any[] } };
};

/** A plugin that hands the finished tree to `onTree` without changing it. */
export const rehypeStaticCopy =
  (onTree: (tree: { type: 'root'; children: any[] } | null) => void) =>
  () =>
  (tree: any) => {
    try {
      onTree(copyTree(tree));
    } catch {
      onTree(null);
    }
  };

/** Throws when React can't render the tree. */
export function renderStaticMdx(
  tree: any,
  dimensions: ImageDimensionsMap = {},
): ReactElement {
  // Through an HTML parser, as in .md pages: a browser corrects HTML such as a
  // <div> in a <p>, and React then finds something else than it rendered.
  const parsed: any = unified().use(rehypeRaw).runSync(tree);
  // The parser repeats unclosed formatting such as <b>, so check once more.
  const html = copyTree(parsed);
  unified()
    .use(rehypeInjectImageDimensions, { dimensions })
    .runSync(html as any);
  return toJsxRuntime(html as any, {
    Fragment: runtime.Fragment,
    jsx: runtime.jsx,
    jsxs: runtime.jsxs,
    // As in .md pages, so a picture is fetched once
    components: {
      img: FsImage,
      // Only Markdown's code blocks get the copy button, as in the browser
      pre: ({ [JSX_MARK]: jsx, ...props }: Record<string, unknown>) =>
        jsx ? <pre {...props} /> : <Pre {...props} />,
    },
  }) as ReactElement;
}

type Budget = { work: number; chars: number; depth: number };

function copyTree(tree: Node) {
  const budget = { work: MAX_WORK, chars: MAX_CHARS, depth: 0 };
  return { type: 'root' as const, children: copyAll(tree.children, budget) };
}

function copyAll(nodes: Node[] = [], budget: Budget): any[] {
  budget.depth++;
  const copies = nodes.flatMap((node) => copy(node, budget));
  budget.depth--;
  return copies;
}

function copy(node: Node, budget: Budget): any[] {
  budget.work -= budget.depth;
  if (budget.work < 0) throw new Error('Too large');
  switch (node.type) {
    case 'text':
      return text(node.value ?? '', budget);
    case 'element':
      return element(
        node.tagName!,
        Object.entries(node.properties ?? {}),
        node,
        budget,
      );
    case 'mdxJsxFlowElement':
    case 'mdxJsxTextElement': {
      const name = node.name === JSX_IMAGE_COMPONENT ? 'img' : node.name;
      // A component or fragment: what it does is unknown, what it wraps isn't.
      if (!name || !/^[a-z]/.test(name)) return copyAll(node.children, budget);
      const attributes: [string, unknown][] = [];
      for (const attribute of node.attributes ?? []) {
        const key = attribute.name;
        const value =
          key === 'style' ? styleValue(attribute) : attributeValue(attribute);
        // It may hide the element, and we can't tell.
        if (
          value === undefined &&
          (!key || key === 'style' || key === 'hidden')
        )
          return [];
        if (value !== undefined) attributes.push([key, value]);
      }
      if (name === 'pre') attributes.push([JSX_MARK, 'true']);
      return element(name, attributes, node, budget);
    }
    case 'mdxFlowExpression':
    case 'mdxTextExpression': {
      const value = literal(expressionOf(node));
      return typeof value === 'string' || typeof value === 'number'
        ? text(String(value), budget)
        : [];
    }
    default:
      return [];
  }
}

function text(value: string, budget: Budget): any[] {
  budget.chars -= value.length;
  if (budget.chars < 0) throw new Error('Too large');
  return [{ type: 'text', value }];
}

function element(
  tagName: string,
  attributes: [string, unknown][],
  node: Node,
  budget: Budget,
): any[] {
  if (!TAGS.has(tagName)) return [];
  // Only the checkbox of a task list
  if (tagName === 'input' && !attributes.some(([name]) => name === 'disabled'))
    return [];
  const properties: Record<string, unknown> = {};
  for (const [rawName, value] of attributes) {
    const name = RENAMED[rawName] ?? rawName;
    if (name === 'hidden') {
      if (value !== false && value !== null) return [];
    } else if (name === 'style') {
      const style = typeof value === 'object' ? toCss(value as any) : value;
      if (typeof style === 'string') properties.style = style;
    } else if (
      ATTRIBUTES.has(name) ||
      /^(aria|data)(-[a-z][a-z0-9-]*|[A-Z][A-Za-z0-9]*)$/.test(name)
    ) {
      if (URL_ATTRIBUTES.has(name) && !isSafeUrl(value)) continue;
      if (typeof value !== 'object' || Array.isArray(value))
        properties[name] = value;
    }
  }
  for (const value of Object.values(properties)) {
    budget.chars -= String(value).length;
  }
  return [
    {
      type: 'element',
      tagName,
      properties,
      // React throws when one of these has content
      children: VOID.has(tagName) ? [] : copyAll(node.children, budget),
    },
  ];
}

/** Links and pictures only: `javascript:` and the like are left out. */
function isSafeUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  // Browsers ignore control characters and spaces in a scheme.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
  const scheme = /^([^:/?#]*):/.exec(
    value.replace(/[\u0000-\u0020]/g, ''),
  )?.[1];
  return !scheme || /^(https?|mailto|tel|obsidian)$/i.test(scheme);
}

/** `undefined`: not a literal. */
function attributeValue(attribute: any): Literal | undefined {
  if (attribute.type !== 'mdxJsxAttribute') return undefined; // {...props}
  if (attribute.value === null || attribute.value === undefined) return true;
  if (typeof attribute.value === 'string') return attribute.value;
  return literal(expressionOf(attribute.value));
}

/** The readable part of a style. `undefined`: it may hide the element. */
function styleValue(attribute: any): Literal | undefined {
  const expression = expressionOf(attribute.value);
  if (expression?.type !== 'ObjectExpression') return attributeValue(attribute);
  const style: { [key: string]: Literal } = Object.create(null);
  for (const property of expression.properties) {
    if (property.type !== 'Property' || property.computed) return undefined;
    const name = property.key.name ?? String(property.key.value);
    const value = literal(property.value);
    if (value !== undefined) style[name] = value;
    else if (/^(display|visibility|opacity)$/.test(name)) return undefined;
  }
  return style;
}

function expressionOf(node: any): any {
  const body = node?.data?.estree?.body;
  return body?.length === 1 && body[0].type === 'ExpressionStatement'
    ? body[0].expression
    : undefined;
}

/** The value of a literal in the source. Never runs anything. */
function literal(expression: any): Literal | undefined {
  if (expression?.type === 'Literal') {
    const { value } = expression;
    return value === null ||
      ['string', 'number', 'boolean'].includes(typeof value)
      ? value
      : undefined;
  }
  if (expression?.type === 'TemplateLiteral' && !expression.expressions.length)
    return expression.quasis[0].value.cooked ?? undefined;
  if (expression?.type === 'UnaryExpression' && expression.operator === '-') {
    const value = literal(expression.argument);
    return typeof value === 'number' ? -value : undefined;
  }
  return undefined;
}

function toCss(style: Record<string, Literal> | null): string {
  return Object.entries(style ?? {})
    .filter(
      ([, value]) => typeof value === 'string' || typeof value === 'number',
    )
    .map(([name, value]) => {
      const property = name.startsWith('--')
        ? name
        : name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
      const unit =
        typeof value === 'number' &&
        value !== 0 &&
        !UNITLESS.has(name) &&
        !name.startsWith('--')
          ? 'px'
          : '';
      return `${property}: ${value}${unit}`;
    })
    .join('; ');
}
