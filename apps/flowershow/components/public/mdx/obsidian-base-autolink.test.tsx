import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/image', () => ({
  default: (p: any) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img data-sizes={p.sizes} src={p.src} alt={p.alt} />
  ),
}));

vi.mock('@/lib/resolve-link', () => ({
  resolveContentLink: ({ target }: { target: string }) => {
    const clean = target.replace(/^\/+/, '').replace(/\.(md|mdx)$/i, '');
    return `/${clean}`;
  },
}));

import { autolinkText } from './autolink-text';
import { ObsidianBaseCards } from './obsidian-base-cards';
import { ObsidianBaseList } from './obsidian-base-list';
import { ObsidianBaseTable } from './obsidian-base-table';

afterEach(() => {
  cleanup();
});

describe('autolinkText', () => {
  it('links HTTP(S), www., and email addresses while preserving surrounding text', () => {
    const { container } = render(
      <div>
        {autolinkText(
          'See https://example.com. Visit (https://y.com/a_(b)), (www.docs.example.org/guide), or email me@example.com or mailto:team@example.org.',
        )}
      </div>,
    );

    const links = Array.from(container.querySelectorAll('a'));
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['https://example.com', 'https://example.com'],
      ['https://y.com/a_(b)', 'https://y.com/a_(b)'],
      ['www.docs.example.org/guide', 'https://www.docs.example.org/guide'],
      ['me@example.com', 'mailto:me@example.com'],
      ['mailto:team@example.org', 'mailto:team@example.org'],
    ]);

    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(links[2]).toHaveAttribute('target', '_blank');
    expect(links[2]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(links[3]).not.toHaveAttribute('target');
    expect(links[4]).not.toHaveAttribute('target');

    expect(container.textContent).toBe(
      'See https://example.com. Visit (https://y.com/a_(b)), (www.docs.example.org/guide), or email me@example.com or mailto:team@example.org.',
    );

    const firstLink = links[0];
    if (!firstLink) {
      throw new Error('Expected at least one autolinked anchor');
    }
    expect(firstLink.style.color).toBe('rgb(25, 118, 210)');
    expect(firstLink.style.textDecoration).toBe('none');
    fireEvent.mouseEnter(firstLink);
    expect(firstLink.style.textDecoration).toBe('underline');
    fireEvent.mouseLeave(firstLink);
    expect(firstLink.style.textDecoration).toBe('none');
  });

  it('does not linkify markdown filenames, bare domains, protocol-relative paths, or IPs', () => {
    const { container } = render(
      <div>
        {autolinkText('dune.md README.md foo.com //books/dune 127.0.0.1')}
      </div>,
    );

    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toBe(
      'dune.md README.md foo.com //books/dune 127.0.0.1',
    );
  });
});

describe('autolinkText edge cases', () => {
  const hrefs = (value: string) => {
    const { container } = render(<div>{autolinkText(value)}</div>);
    expect(container.textContent).toBe(value);
    return Array.from(container.querySelectorAll('a')).map((a) =>
      a.getAttribute('href'),
    );
  };

  it('links each item of a list property separately', () => {
    const urls = ['https://a.com/x', 'https://b.com/y'];
    expect(hrefs(String(urls))).toEqual(urls);
    expect(hrefs(JSON.stringify(urls))).toEqual(urls);
    expect(hrefs('a@b.com,c@d.com')).toEqual([
      'mailto:a@b.com',
      'mailto:c@d.com',
    ]);
    expect(hrefs('https://maps.example.com/@52.5,13.4,15z')).toEqual([
      'https://maps.example.com/@52.5,13.4,15z',
    ]);
  });

  it('never links unsafe schemes', () => {
    expect(
      hrefs(
        'javascript:alert(1) data:text/html,x vbscript:x file:///etc ftp://x.com',
      ),
    ).toEqual([]);
  });

  it('stays fast on a very long value', () => {
    const start = performance.now();
    autolinkText('a@b.com '.repeat(16000));
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

describe('ObsidianBaseTable autolinking', () => {
  const originalOffsetWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetWidth',
  );
  const originalClientWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientWidth',
  );
  const originalOffsetHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetHeight',
  );
  const originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientHeight',
  );

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      value: 1400,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      value: 1400,
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      value: 600,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      value: 600,
    });
  });

  afterEach(() => {
    if (originalOffsetWidth) {
      Object.defineProperty(
        HTMLElement.prototype,
        'offsetWidth',
        originalOffsetWidth,
      );
    }
    if (originalClientWidth) {
      Object.defineProperty(
        HTMLElement.prototype,
        'clientWidth',
        originalClientWidth,
      );
    }
    if (originalOffsetHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        'offsetHeight',
        originalOffsetHeight,
      );
    }
    if (originalClientHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        'clientHeight',
        originalClientHeight,
      );
    }
  });

  it('renders autolinked metadata alongside file.name links, wiki-links, plain filenames, and empty cells', () => {
    const rows = JSON.stringify([
      {
        path: 'books/dune.md',
        appPath: '/books/dune',
        metadata: {
          website: 'https://dune.example.com',
          notes: 'Docs at www.arrakis.example.org or paul@arrakis.example.com.',
          related: '[[author-notes]]',
          basename: 'dune.md',
        },
      },
    ]);

    const { container } = render(
      <ObsidianBaseTable
        columns={JSON.stringify([
          'file.name',
          'website',
          'notes',
          'related',
          'basename',
          'missing',
        ])}
        rows={rows}
        siteHostname="example.flowershow.app"
        allSitePaths={JSON.stringify([
          'books/dune.md',
          'notes/author-notes.md',
        ])}
      />,
    );

    const fileLink = screen.getByRole('link', { name: 'dune' });
    expect(fileLink).toHaveAttribute('href', '/books/dune');

    const wikiLink = screen.getByRole('link', { name: 'author-notes' });
    expect(wikiLink).toHaveAttribute('href', '/notes/author-notes');

    const extUrl = screen.getByRole('link', {
      name: 'https://dune.example.com',
    });
    expect(extUrl).toHaveAttribute('href', 'https://dune.example.com');
    expect(extUrl).toHaveAttribute('target', '_blank');
    expect(extUrl).toHaveAttribute('rel', 'noopener noreferrer');

    const wwwUrl = screen.getByRole('link', {
      name: 'www.arrakis.example.org',
    });
    expect(wwwUrl).toHaveAttribute('href', 'https://www.arrakis.example.org');
    expect(wwwUrl).toHaveAttribute('target', '_blank');

    const emailLink = screen.getByRole('link', {
      name: 'paul@arrakis.example.com',
    });
    expect(emailLink).toHaveAttribute(
      'href',
      'mailto:paul@arrakis.example.com',
    );

    expect(screen.queryByRole('link', { name: 'dune.md' })).toBeNull();
    expect(container.textContent).toContain('dune.md');
    expect(container.textContent).toContain('—');
  });
});

describe('ObsidianBaseCards autolinking', () => {
  it('renders autolinked metadata outside the card action link without nesting anchors', () => {
    const rows = JSON.stringify([
      {
        path: 'books/dune.md',
        appPath: '/books/dune',
        metadata: {
          image: 'https://cdn.example.com/dune.jpg',
          website: 'https://dune.example.com',
          contact:
            'Email paul@arrakis.example.com or visit www.arrakis.example.org',
          related: '[[author-notes]]',
          basename: 'dune.md',
        },
      },
    ]);

    const { container } = render(
      <ObsidianBaseCards
        rows={rows}
        siteHostname="example.flowershow.app"
        image="note.image"
        order={['file.name', 'website', 'contact', 'related', 'basename']}
        allSitePaths={JSON.stringify([
          'books/dune.md',
          'notes/author-notes.md',
        ])}
      />,
    );

    expect(container.querySelectorAll('a a')).toHaveLength(0);

    // The card link's overlay covers the card; metadata links sit above it.
    const cardLink = container.querySelector('.MuiCardActionArea-root')!;
    expect(getComputedStyle(cardLink).position).toBe('static');

    const cardHeaderLink = container.querySelector('a[href="/books/dune"]');
    expect(cardHeaderLink).not.toBeNull();

    const extUrl = screen.getByRole('link', {
      name: 'https://dune.example.com',
    });
    expect(extUrl).toHaveAttribute('target', '_blank');
    expect(extUrl).toHaveAttribute('rel', 'noopener noreferrer');

    const wwwUrl = screen.getByRole('link', {
      name: 'www.arrakis.example.org',
    });
    expect(wwwUrl).toHaveAttribute('href', 'https://www.arrakis.example.org');

    const emailLink = screen.getByRole('link', {
      name: 'paul@arrakis.example.com',
    });
    expect(emailLink).toHaveAttribute(
      'href',
      'mailto:paul@arrakis.example.com',
    );

    expect(screen.getByRole('link', { name: 'author-notes' })).toHaveAttribute(
      'href',
      '/notes/author-notes',
    );
    expect(screen.queryByRole('link', { name: 'dune.md' })).toBeNull();
  });

  it('keeps single-field file.name cards clickable with exact accessible name', () => {
    const rows = JSON.stringify([
      {
        path: 'books/dune.md',
        appPath: '/books/dune',
        metadata: {},
      },
    ]);

    render(
      <ObsidianBaseCards
        rows={rows}
        siteHostname="example.flowershow.app"
        order={['file.name']}
      />,
    );

    const dune = screen.getByRole('link', { name: 'dune' });
    expect(dune).toHaveAttribute('href', '/books/dune');
  });
});

describe('ObsidianBaseCards without a title value', () => {
  it('still links the card to its note', () => {
    render(
      <ObsidianBaseCards
        rows={JSON.stringify([
          {
            path: 'books/dune.md',
            appPath: '/books/dune',
            metadata: { status: 'read' },
          },
        ])}
        siteHostname="example.flowershow.app"
        order={['missing', 'status']}
      />,
    );
    expect(screen.getByRole('link', { name: 'dune' })).toHaveAttribute(
      'href',
      '/books/dune',
    );
  });
});

describe('ObsidianBaseList autolinking', () => {
  it('autolinks URLs and emails in list items while preserving file.name, wiki-links, and plain filenames', () => {
    const rows = JSON.stringify([
      {
        path: 'books/dune.md',
        appPath: '/books/dune',
        metadata: {
          website: 'https://dune.example.com',
          notes:
            'Visit www.arrakis.example.org or mail alice@arrakis.example.com',
          related: '[[author-notes]]',
          basename: 'dune.md',
        },
      },
    ]);

    const { container } = render(
      <ObsidianBaseList
        rows={rows}
        siteHostname="example.flowershow.app"
        order={['file.name', 'website', 'notes', 'related', 'basename']}
        allSitePaths={JSON.stringify([
          'books/dune.md',
          'notes/author-notes.md',
        ])}
      />,
    );

    expect(screen.getByRole('link', { name: 'dune' })).toHaveAttribute(
      'href',
      '/books/dune',
    );
    expect(
      screen.getByRole('link', { name: 'https://dune.example.com' }),
    ).toHaveAttribute('target', '_blank');
    expect(
      screen.getByRole('link', { name: 'www.arrakis.example.org' }),
    ).toHaveAttribute('href', 'https://www.arrakis.example.org');
    expect(
      screen.getByRole('link', { name: 'alice@arrakis.example.com' }),
    ).toHaveAttribute('href', 'mailto:alice@arrakis.example.com');
    expect(screen.getByRole('link', { name: 'author-notes' })).toHaveAttribute(
      'href',
      '/notes/author-notes',
    );
    expect(screen.queryByRole('link', { name: 'dune.md' })).toBeNull();
    expect(container.textContent).toContain('dune.md');
  });
});
