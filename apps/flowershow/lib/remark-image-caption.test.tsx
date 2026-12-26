import { renderToStaticMarkup } from 'react-dom/server';
import { evaluate } from 'next-mdx-remote-client/rsc';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: {} }));
vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt?: string }) => (
    // biome-ignore lint/performance/noImgElement: stands in for next/image
    <img src={src} alt={alt ?? ''} />
  ),
}));

import { getMdxOptions, processMarkdown } from './markdown';

const files = ['meadow.jpg', 'sea.png', 'clip.mp4', 'note.md'];
const base = {
  files,
  filePath: 'page.md',
  siteHostname: 'site.example',
  permalinks: {},
};

async function md(source: string) {
  const element = await processMarkdown(source, {
    ...base,
    imageDimensions: {},
  });
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(element);
  return host;
}

const figcaption = (host: HTMLElement) =>
  host.querySelector('figure.image-figure > figcaption.image-figure-caption');

describe('[!caption] callout', () => {
  it('makes a figure from a wiki embed with a width and rich caption', async () => {
    const host = await md(
      '> [!caption]\n> ![[meadow.jpg|600]]\n> The *meadow*, [June](/june).',
    );
    const figure = host.querySelector('figure.image-figure')!;
    expect(figure.querySelector('img')?.getAttribute('src')).toContain(
      'meadow.jpg',
    );
    expect(figcaption(host)?.textContent).toBe('The meadow, June.');
    expect(figcaption(host)?.querySelector('em, a')).toBeTruthy();
    expect(figcaption(host)?.querySelector('p')).toBeNull();
    expect(host.textContent).not.toContain('[!');
    expect(host.querySelector('blockquote, [data-callout]')).toBeNull();
  });

  it('takes a standard image, any case and fold sign, with a blank line', async () => {
    const host = await md(
      '> [!Caption]-\n> ![Meadow](meadow.jpg)\n>\n> In June.',
    );
    expect(host.querySelector('figure img')?.getAttribute('alt')).toBe(
      'Meadow',
    );
    expect(figcaption(host)?.textContent?.trim()).toBe('In June.');
  });

  it('keeps text on the marker line as part of the caption', async () => {
    const host = await md(
      '> [!caption] The meadow.\n> ![[meadow.jpg]]\n> In June.',
    );
    expect(figcaption(host)?.textContent).toBe('The meadow. In June.');
  });

  it('accepts several images, linked images and video', async () => {
    const host = await md(
      '> [!caption]\n> [![[meadow.jpg]]](/big)\n>\n> ![[sea.png]] ![[clip.mp4]]\n> Three views.',
    );
    const figure = host.querySelector('figure.image-figure')!;
    expect(figure.querySelectorAll('img')).toHaveLength(2);
    expect(figure.querySelector('video')).toBeTruthy();
    expect(figcaption(host)?.textContent).toBe('Three views.');
  });

  it('takes a raw <img>', async () => {
    const host = await md('> [!caption]\n> <img src="/a.png">\n> Words.');
    expect(host.querySelector('figure img')).toBeTruthy();
    expect(figcaption(host)?.textContent?.trim()).toBe('Words.');
  });

  it('has no figcaption when there is no text', async () => {
    const host = await md('> [!caption]\n> ![[meadow.jpg]]');
    expect(host.querySelector('figure.image-figure img')).toBeTruthy();
    expect(host.querySelector('figcaption')).toBeNull();
  });

  it('works nested in a list', async () => {
    const host = await md('- > [!caption]\n  > ![[sea.png]]\n  > The sea.');
    expect(host.querySelector('li figure figcaption')?.textContent).toBe(
      'The sea.',
    );
  });

  it.each([
    ['no image', '> [!caption]\n> Just words.'],
    ['text before the image', '> [!caption]\n> Look: ![[meadow.jpg]]'],
    ['a note embed', '> [!caption]\n> ![[note]]\n> Words.'],
    ['raw video HTML', '> [!caption]\n> <video src="a.mp4"></video>\n> Words.'],
    [
      'a Markdown YouTube link',
      '> [!caption]\n> ![](https://youtu.be/dQw4w9WgXcQ)\n> Words.',
    ],
    ['another callout', '> [!note]\n> ![[meadow.jpg]]\n> Words.'],
    ['a plain quote', '> ![[meadow.jpg]]\n> Words.'],
  ])('leaves %s as it was', async (_, source) => {
    const host = await md(source);
    expect(host.querySelector('figure.image-figure')).toBeNull();
    expect(host.textContent).toMatch(/words|Look/i);
  });

  it('works in the MDX pipeline', async () => {
    const { content } = await evaluate({
      source: '> [!caption]\n> ![[meadow.jpg]]\n> The meadow.',
      options: getMdxOptions({ ...base, siteId: undefined as never }),
      components: {},
    });
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(content);
    expect(figcaption(host)?.textContent?.trim()).toBe('The meadow.');
    expect(host.querySelector('figure img')).toBeTruthy();
  });
});
