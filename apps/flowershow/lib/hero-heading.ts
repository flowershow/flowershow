import type { Root, RootContent } from 'mdast';
import { visit } from 'unist-util-visit';
import { parseBody, withoutFrontmatter } from '@/lib/listing/route';

/** Letters and digits only, so punctuation and case don't count. */
const lettersOf = (text: string) =>
  text.replace(/[^\p{L}\p{M}\p{N}]/gu, '').toLowerCase() || text.trim();

/** As the worker's extractTitle, which makes the title of a page without one. */
const titleFromSource = (heading: string) =>
  heading
    .replace(/^\s*#\s+/, '')
    .replace(/\[\[([\S\s]*?)]]/, '$1')
    .replace(/[_*~`>]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1');

/** Comments, link definitions, and MDX imports, exports and expressions. */
const showsNothing = (node: RootContent, source: string) =>
  node.type === 'definition' ||
  (node.type === 'html' && /^\s*<!--[\s\S]*-->\s*$/.test(node.value)) ||
  (node.type === 'paragraph' && /^(?:import|export)\s|^\{\/\*/.test(source));

/**
 * Whether the page's text opens with an `# h1` that says something else than
 * the hero's title. The CSS hides an opening h1, because the header shows it
 * as the title; under a hero that has another title it would be lost.
 */
export function hasOwnHeading(content: string, heroTitle?: string): boolean {
  const body = withoutFrontmatter(content);
  const sourceOf = (node: RootContent) =>
    body.slice(node.position?.start.offset, node.position?.end.offset);
  const first = (parseBody(content) as Root).children.find(
    (node) => !showsNothing(node, sourceOf(node)),
  );
  if (first?.type !== 'heading' || first.depth !== 1) return false;

  let text = '';
  visit(first, (node) => {
    if (node.type === 'text' || node.type === 'inlineCode') text += node.value;
  });
  // A wikilink shows its alias
  text = text.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)]]/g, '$1');

  const title = lettersOf(heroTitle ?? '');
  return (
    lettersOf(text) !== title &&
    lettersOf(titleFromSource(sourceOf(first))) !== title
  );
}
