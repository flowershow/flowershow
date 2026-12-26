import { describe, expect, it } from 'vitest';
import { pageHeaderBreadcrumbs } from './breadcrumbs';
import type { SiteTree } from './build-site-tree';
import { buildSiteTree, isUnderDir, withoutDrafts } from './build-site-tree';

type TestMetadata = {
  title: string;
};

const blobs: any[] = [
  {
    path: 'README.md',
    appPath: '/',
    metadata: {
      title: 'Top README',
    },
  },
  {
    path: 'notes/abc.md',
    appPath: '/notes/abc',
    metadata: {
      title: 'ABC Note',
    },
  },
  {
    path: 'notes/xyz.md',
    appPath: '/notes/xyz',
    metadata: {
      title: 'XYZ Note',
    },
  },
  {
    path: 'notes/README.md',
    appPath: '/notes',
    metadata: {
      title: 'README Note',
    },
  },
  {
    path: 'guide/README.md',
    appPath: '/guide',
    metadata: {
      title: 'Guide README',
    },
  },
  {
    path: 'guide/quickstart/README.md',
    appPath: '/guide/quickstart',
    metadata: {
      title: 'Quickstart README',
    },
  },
  {
    path: 'guide/quickstart/01-start-here.md',
    appPath: '/guide/quickstart/01-start-here',
    metadata: {
      title: 'BBB Start Here',
    },
  },
  {
    path: 'guide/quickstart/02-next-go-here.md',
    appPath: '/guide/quickstart/02-next-go-here',
    metadata: {
      title: 'AAA Next Go Here',
    },
  },
  {
    path: 'guide/quickstart/03-and-then-here.md',
    appPath: '/guide/quickstart/03-and-then-here',
    metadata: {
      title: 'CCC End Here',
    },
  },
];

describe('Site Tree', () => {
  it('Site tree with files ordered by file name', () => {
    const expectedSiteTree: SiteTree<TestMetadata> = {
      kind: 'root',
      label: 'root',
      path: null,
      children: [
        {
          kind: 'dir',
          label: 'Guide README',
          name: 'guide',
          path: 'guide',
          urlPath: '/guide',
          children: [
            {
              kind: 'dir',
              label: 'Quickstart README',
              name: 'quickstart',
              path: 'guide/quickstart',
              urlPath: '/guide/quickstart',
              children: [
                {
                  kind: 'file',
                  label: 'BBB Start Here',
                  name: '01-start-here.md',
                  path: 'guide/quickstart/01-start-here.md',
                  urlPath: '/guide/quickstart/01-start-here',
                  metadata: {
                    title: 'BBB Start Here',
                  },
                },
                {
                  kind: 'file',
                  label: 'AAA Next Go Here',
                  name: '02-next-go-here.md',
                  path: 'guide/quickstart/02-next-go-here.md',
                  urlPath: '/guide/quickstart/02-next-go-here',
                  metadata: {
                    title: 'AAA Next Go Here',
                  },
                },
                {
                  kind: 'file',
                  label: 'CCC End Here',
                  name: '03-and-then-here.md',
                  path: 'guide/quickstart/03-and-then-here.md',
                  urlPath: '/guide/quickstart/03-and-then-here',
                  metadata: {
                    title: 'CCC End Here',
                  },
                },
                {
                  kind: 'file',
                  label: 'Quickstart README',
                  name: 'README.md',
                  path: 'guide/quickstart/README.md',
                  urlPath: '/guide/quickstart',
                  metadata: {
                    title: 'Quickstart README',
                  },
                },
              ],
            },
            {
              kind: 'file',
              label: 'Guide README',
              name: 'README.md',
              path: 'guide/README.md',
              urlPath: '/guide',
              metadata: {
                title: 'Guide README',
              },
            },
          ],
        },
        {
          kind: 'dir',
          label: 'README Note',
          path: 'notes',
          urlPath: '/notes',
          name: 'notes',
          children: [
            {
              kind: 'file',
              label: 'ABC Note',
              name: 'abc.md',
              path: 'notes/abc.md',
              urlPath: '/notes/abc',
              metadata: {
                title: 'ABC Note',
              },
            },
            {
              kind: 'file',
              label: 'README Note',
              name: 'README.md',
              path: 'notes/README.md',
              urlPath: '/notes',
              metadata: {
                title: 'README Note',
              },
            },
            {
              kind: 'file',
              label: 'XYZ Note',
              name: 'xyz.md',
              path: 'notes/xyz.md',
              urlPath: '/notes/xyz',
              metadata: {
                title: 'XYZ Note',
              },
            },
          ],
        },
        {
          kind: 'file',
          label: 'Top README',
          name: 'README.md',
          path: 'README.md',
          urlPath: '/',
          metadata: {
            title: 'Top README',
          },
        },
      ],
    };

    const siteMap = buildSiteTree(blobs);
    // console.log({
    //   siteMap: JSON.stringify(siteMap, null, 2),
    //   expectedSiteMap: JSON.stringify(expectedSiteTree, null, 2),
    // });
    expect(siteMap).toMatchObject(expectedSiteTree);
  });

  it('Site tree with files ordered by title (default)', () => {
    const expectedSiteTree: SiteTree<TestMetadata> = {
      kind: 'root',
      label: 'root',
      path: null,
      children: [
        {
          kind: 'dir',
          label: 'Guide README',
          name: 'guide',
          path: 'guide',
          urlPath: '/guide',
          children: [
            {
              kind: 'dir',
              label: 'Quickstart README',
              name: 'quickstart',
              path: 'guide/quickstart',
              urlPath: '/guide/quickstart',
              children: [
                {
                  kind: 'file',
                  label: 'AAA Next Go Here',
                  name: '02-next-go-here.md',
                  path: 'guide/quickstart/02-next-go-here.md',
                  urlPath: '/guide/quickstart/02-next-go-here',
                  metadata: {
                    title: 'AAA Next Go Here',
                  },
                },
                {
                  kind: 'file',
                  label: 'BBB Start Here',
                  name: '01-start-here.md',
                  path: 'guide/quickstart/01-start-here.md',
                  urlPath: '/guide/quickstart/01-start-here',
                  metadata: {
                    title: 'BBB Start Here',
                  },
                },
                {
                  kind: 'file',
                  label: 'CCC End Here',
                  name: '03-and-then-here.md',
                  path: 'guide/quickstart/03-and-then-here.md',
                  urlPath: '/guide/quickstart/03-and-then-here',
                  metadata: {
                    title: 'CCC End Here',
                  },
                },
                {
                  kind: 'file',
                  label: 'Quickstart README',
                  name: 'README.md',
                  path: 'guide/quickstart/README.md',
                  urlPath: '/guide/quickstart',
                  metadata: {
                    title: 'Quickstart README',
                  },
                },
              ],
            },
            {
              kind: 'file',
              label: 'Guide README',
              name: 'README.md',
              path: 'guide/README.md',
              urlPath: '/guide',
              metadata: {
                title: 'Guide README',
              },
            },
          ],
        },
        {
          kind: 'dir',
          label: 'README Note',
          path: 'notes',
          urlPath: '/notes',
          name: 'notes',
          children: [
            {
              kind: 'file',
              label: 'ABC Note',
              name: 'abc.md',
              path: 'notes/abc.md',
              urlPath: '/notes/abc',
              metadata: {
                title: 'ABC Note',
              },
            },
            {
              kind: 'file',
              label: 'README Note',
              name: 'README.md',
              path: 'notes/README.md',
              urlPath: '/notes',
              metadata: {
                title: 'README Note',
              },
            },
            {
              kind: 'file',
              label: 'XYZ Note',
              name: 'xyz.md',
              path: 'notes/xyz.md',
              urlPath: '/notes/xyz',
              metadata: {
                title: 'XYZ Note',
              },
            },
          ],
        },
        {
          kind: 'file',
          label: 'Top README',
          name: 'README.md',
          path: 'README.md',
          urlPath: '/',
          metadata: {
            title: 'Top README',
          },
        },
      ],
    };

    const siteMap = buildSiteTree(blobs, { orderBy: 'title' });
    expect(siteMap).toMatchObject(expectedSiteTree);
  });

  it('includes canvas files using appPath (extension-stripped) for the URL and filename as label', () => {
    const canvasBlobs: any[] = [
      {
        path: 'Roadmap.canvas',
        appPath: '/Roadmap',
        permalink: null,
        metadata: null,
      },
      {
        path: 'notes/architecture.canvas',
        appPath: '/notes/architecture',
        permalink: null,
        metadata: null,
      },
    ];

    const siteMap = buildSiteTree(canvasBlobs, { orderBy: 'title' });

    expect(siteMap).toMatchObject({
      kind: 'root',
      children: [
        {
          kind: 'dir',
          name: 'notes',
          children: [
            {
              kind: 'file',
              label: 'architecture.canvas',
              name: 'architecture.canvas',
              path: 'notes/architecture.canvas',
              urlPath: '/notes/architecture',
            },
          ],
        },
        {
          kind: 'file',
          label: 'Roadmap.canvas',
          name: 'Roadmap.canvas',
          path: 'Roadmap.canvas',
          urlPath: '/Roadmap',
        },
      ],
    });
  });

  it('includes html files using path as URL (no appPath) and filename as label', () => {
    const htmlBlobs: any[] = [
      {
        path: 'report.html',
        appPath: null,
        permalink: null,
        metadata: null,
      },
      {
        path: 'docs/test.html',
        appPath: null,
        permalink: null,
        metadata: null,
      },
    ];

    const siteMap = buildSiteTree(htmlBlobs, { orderBy: 'title' });

    expect(siteMap).toMatchObject({
      kind: 'root',
      children: [
        {
          kind: 'dir',
          name: 'docs',
          children: [
            {
              kind: 'file',
              label: 'test.html',
              name: 'test.html',
              path: 'docs/test.html',
              urlPath: '/docs/test.html',
            },
          ],
        },
        {
          kind: 'file',
          label: 'report.html',
          name: 'report.html',
          path: 'report.html',
          urlPath: '/report.html',
        },
      ],
    });
  });
});

describe('withoutDrafts (sidebar)', () => {
  it('drops draft pages and folders left with only drafts', () => {
    const tree = buildSiteTree([
      { path: 'a.md', appPath: '/a', metadata: { title: 'A' } },
      { path: 'd.md', appPath: '/d', metadata: { title: 'D', draft: true } },
      {
        path: 'wip/x.md',
        appPath: '/wip/x',
        metadata: { title: 'X', draft: 'true' },
      },
      { path: 'docs/y.md', appPath: '/docs/y', metadata: { title: 'Y' } },
      {
        path: 'docs/z.md',
        appPath: '/docs/z',
        metadata: { title: 'Z', draft: true },
      },
    ] as any[]);
    const pruned = withoutDrafts(tree.children);
    expect(JSON.stringify(pruned)).not.toMatch(
      /"path":"(d\.md|wip|docs\/z\.md)"/,
    );
    expect(pruned.map((n) => n.path)).toEqual(['docs', 'a.md']);
    expect(tree.children.map((n) => n.path)).toContain('d.md'); // the input is not mutated
  });
});

describe('folder notes (Obsidian `x.md` beside `x/`)', () => {
  const tree = buildSiteTree([
    {
      path: 'projects/pipeline.md',
      appPath: '/projects/pipeline',
      metadata: { title: 'Pipeline note' },
    },
    {
      path: 'projects/pipeline/background.md',
      appPath: '/projects/pipeline/background',
      metadata: { title: 'Background' },
    },
    {
      path: 'projects/solo.md',
      appPath: '/projects/solo',
      metadata: { title: 'Solo' },
    },
    {
      path: 'projects/elsewhere.md',
      appPath: '/projects/elsewhere',
      permalink: '/somewhere-else',
      metadata: { title: 'Elsewhere' },
    },
    {
      path: 'projects/elsewhere/a.md',
      appPath: '/projects/elsewhere/a',
      metadata: { title: 'A' },
    },
  ] as any[]);
  const projects = tree.children[0] as any;

  it('puts the note inside its folder, as an index page is', () => {
    const pipeline = projects.children.find((n: any) => n.name === 'pipeline');
    expect(pipeline.children.map((n: any) => n.path)).toEqual([
      'projects/pipeline/background.md',
      'projects/pipeline.md',
    ]);
  });

  it('leaves other pages, and a note served at another URL, where they are', () => {
    expect(projects.children.map((n: any) => n.path)).toEqual([
      'projects/elsewhere',
      'projects/pipeline',
      'projects/elsewhere.md',
      'projects/solo.md',
    ]);
  });

  it('links the folder crumb to the note', () => {
    expect(
      pageHeaderBreadcrumbs({
        tree: tree.children,
        pagePath: 'projects/pipeline/background.md',
        title: 'Background',
      }),
    ).toEqual([
      { label: 'Projects', href: null },
      { label: 'Pipeline note', href: '/projects/pipeline' },
      { label: 'Background', href: null },
    ]);
  });
});

describe('folder note in another case (`blog.md` beside `Blog/`)', () => {
  const page = (path: string, title: string) => ({
    path,
    appPath: `/${path.replace(/(\/README)?\.md$/, '')}`,
    metadata: { title },
  });
  const build = (...pages: ReturnType<typeof page>[]) =>
    buildSiteTree(pages as any[]).children as any[];

  it("is the folder's page, at the note's own URL", () => {
    const tree = build(
      page('blog.md', 'My blog'),
      page('Blog/first.md', 'First'),
    );
    expect(tree).toMatchObject([
      { kind: 'dir', path: 'Blog', label: 'My blog', urlPath: '/blog' },
    ]);
    expect(tree[0].children.map((n: any) => n.path)).toEqual([
      'blog.md',
      'Blog/first.md',
    ]);
    expect(
      pageHeaderBreadcrumbs({
        tree,
        pagePath: 'Blog/first.md',
        title: 'First',
      }),
    ).toEqual([
      { label: 'My blog', href: '/blog' },
      { label: 'First', href: null },
    ]);
  });

  it('goes to the folder in its own case when there is one', () => {
    const tree = build(
      page('blog.md', 'My blog'),
      page('Blog/first.md', 'First'),
      page('blog/second.md', 'Second'),
    );
    const urls = tree.map((n) => [n.path, n.urlPath, n.children.length]);
    expect(urls.sort()).toEqual([
      ['Blog', '/Blog', 1],
      ['blog', '/blog', 2],
    ]);
  });

  it('is the same whatever order the files come in', () => {
    const pages = [
      page('blog.md', 'My blog'),
      page('BLOG.md', 'Shouting'),
      page('Blog/first.md', 'First'),
    ];
    expect(build(...pages)).toEqual(build(...pages.reverse()));
    const folders = [
      page('blog.md', 'My blog'),
      page('Blog/first.md', 'First'),
      page('BLOG/second.md', 'Second'),
    ];
    const urls = (tree: any[]) => tree.map((n) => [n.path, n.urlPath]).sort();
    expect(urls(build(...folders))).toEqual(urls(build(...folders.reverse())));
  });

  it('matches in other alphabets', () => {
    const tree = buildSiteTree([
      {
        path: 'élan.md',
        appPath: '/%C3%A9lan',
        metadata: { title: 'Our élan' },
      },
      {
        path: 'Élan/a.md',
        appPath: '/%C3%89lan/a',
        metadata: { title: 'A' },
      },
    ] as any[]).children;
    expect(tree).toMatchObject([{ kind: 'dir', label: 'Our élan' }]);
  });

  it('is only a published Markdown note at its own path', () => {
    const other = [
      { path: 'blog.md', appPath: '/blog', metadata: { draft: true } },
      { path: 'about.md', appPath: '/about', permalink: '/blog' },
      { path: 'blog.md', appPath: '/blog', permalink: '/elsewhere' },
      { path: 'blog.pdf', appPath: '/blog' },
    ];
    for (const file of other) {
      const tree = buildSiteTree([
        { ...file, metadata: { title: 'Secret', ...file.metadata } },
        page('Blog/first.md', 'First'),
      ] as any[]).children;
      expect(tree).toMatchObject([
        { path: 'Blog', label: 'Blog', urlPath: '/Blog' },
        { path: file.path },
      ]);
    }
  });

  it("opens on the folder's pages and the note, not on another folder's", () => {
    const [blog] = build(
      page('blog.md', 'My blog'),
      page('Blog/first.md', 'First'),
    );
    expect(isUnderDir('/Blog/first', blog)).toBe(true);
    expect(isUnderDir('/blog', blog)).toBe(true);
    const [api] = build(page('API/keys.md', 'Keys'));
    expect(isUnderDir('/API/keys', api)).toBe(true);
    expect(isUnderDir('/api-guide', api)).toBe(false);
  });

  it('stays beside a folder that has its own page', () => {
    const readme = build(
      page('blog.md', 'My blog'),
      page('Blog/README.md', 'Index'),
    );
    expect(readme.map((n) => [n.path, n.urlPath])).toEqual([
      ['Blog', '/Blog'],
      ['blog.md', '/blog'],
    ]);
    const note = build(
      page('blog.md', 'My blog'),
      page('Blog.md', 'Exact'),
      page('Blog/first.md', 'First'),
    );
    expect(note.map((n) => [n.path, n.urlPath])).toEqual([
      ['Blog', '/Blog'],
      ['blog.md', '/blog'],
    ]);
  });
});

describe('folder labels', () => {
  const dirs = (tree: SiteTree) =>
    tree.children.filter((n) => n.kind === 'dir').map((n) => n.label);

  it("takes the folder page's title as the folder label", () => {
    const tree = buildSiteTree([
      {
        path: '0-intro/README.md',
        appPath: '/0-intro',
        metadata: { title: 'Intro and motivation' },
      },
      {
        path: '1-basics/index.md',
        appPath: '/1-basics',
        metadata: { title: 'The basics' },
      },
      { path: 'tools.md', appPath: '/tools', metadata: { title: 'Toolkit' } },
      {
        path: 'tools/hammer.md',
        appPath: '/tools/hammer',
        metadata: { title: 'Hammer' },
      },
    ] as any[]);
    expect(dirs(tree)).toEqual([
      'Intro and motivation',
      'The basics',
      'Toolkit',
    ]);
  });

  it('keeps the folder name when the page has no real title or there is no page', () => {
    const tree = buildSiteTree([
      {
        path: 'notes/README.md',
        appPath: '/notes',
        metadata: { title: 'README' },
      },
      { path: 'guide/a.md', appPath: '/guide/a', metadata: { title: 'A' } },
    ] as any[]);
    expect(dirs(tree)).toEqual(['Guide', 'Notes']);
  });

  it('sorts folders by name when ordered by path, by label when ordered by title', () => {
    const blobs = [
      {
        path: '0-intro/README.md',
        appPath: '/0-intro',
        metadata: { title: 'Zebra' },
      },
      {
        path: '1-basics/README.md',
        appPath: '/1-basics',
        metadata: { title: 'Apple' },
      },
    ] as any[];
    expect(dirs(buildSiteTree(blobs, { orderBy: 'path' }))).toEqual([
      'Zebra',
      'Apple',
    ]);
    expect(dirs(buildSiteTree(blobs, { orderBy: 'title' }))).toEqual([
      'Apple',
      'Zebra',
    ]);
  });
});
