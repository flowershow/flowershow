import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
vi.mock('next/image', () => ({
  default: (p: any) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img data-sizes={p.sizes} src={p.src} alt={p.alt} />
  ),
}));
import { ObsidianBaseCards, cardImageSizes } from './obsidian-base-cards';

describe('cardImageSizes', () => {
  it('is responsive, never just the minimum card width', () => {
    expect(cardImageSizes(200)).toBe(
      '(max-width: 480px) 100vw, (max-width: 1024px) 50vw, 33vw',
    );
  });
});

describe('ObsidianBaseCards', () => {
  it('passes responsive sizes to the card image', () => {
    const rows = JSON.stringify([
      { path: 'a.md', metadata: { image: 'https://h/a.jpg' } },
    ]);
    const { container } = render(
      <ObsidianBaseCards
        rows={rows}
        siteHostname="h"
        image="note.image"
        cardSize={200}
      />,
    );
    expect(container.querySelector('img')!.getAttribute('data-sizes')).toBe(
      cardImageSizes(200),
    );
  });
});
