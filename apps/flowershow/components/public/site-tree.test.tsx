import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildSiteTree } from '@/lib/build-site-tree';
import SiteTree from './site-tree';

vi.mock('next/navigation', () => ({ usePathname: () => '/Blog/first' }));

afterEach(cleanup);

it("links a folder to its note in another case, and opens it on the folder's pages", () => {
  const { children } = buildSiteTree([
    { path: 'blog.md', appPath: '/blog', metadata: { title: 'My blog' } },
    {
      path: 'Blog/first.md',
      appPath: '/Blog/first',
      metadata: { title: 'First' },
    },
  ] as any[]);
  render(<SiteTree items={children} />);
  const links = screen.getAllByRole('link');
  expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
    ['My blog', '/blog'],
    ['First', '/Blog/first'],
  ]);
});
