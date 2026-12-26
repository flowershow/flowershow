import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';
import { parseBody, withoutFrontmatter } from '@/lib/listing/route';

/** Letters and digits only, so formatting, punctuation and case don't count. */
const lettersOf = (text: string) => {
  const letters = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '')
    .toLowerCase();
  return letters || text.trim();
};

/**
 * Whether the page's text opens with an `# h1` that says something else than
 * the hero's title. The page's CSS hides an opening h1, because the header
 * shows it as the title; under a hero that has another title it would be lost.
 */
export function hasOwnHeading(content: string, heroTitle?: string): boolean {
  const first = (parseBody(content) as Root).children.find(
    (node) =>
      !(node.type === 'html' && /^\s*<!--[\s\S]*-->\s*$/.test(node.value)),
  );
  if (first?.type !== 'heading' || first.depth !== 1) return false;
  let text = '';
  visit(first, (node) => {
    if (node.type === 'text' || node.type === 'inlineCode') text += node.value;
  });
  // The source too: a page without a `title` gets it from there (the worker's extractTitle)
  const source = withoutFrontmatter(content)
    .slice(first.position?.start.offset, first.position?.end.offset)
    .replace(/^\s*#\s/, '');
  const title = lettersOf(heroTitle ?? '');
  return lettersOf(text) !== title && lettersOf(source) !== title;
}
