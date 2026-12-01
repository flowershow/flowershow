import markdown from 'remark-parse';
import { unified } from 'unified';
import { select } from 'unist-util-select';
import { visit } from 'unist-util-visit';

import wikiLinkPlugin from '../src/lib/remarkWikiLink';

describe('remark-wiki-link', () => {
  describe('Parses a wikilink', () => {
    test('that has a matching file', () => {
      const processor = unified()
        .use(markdown)
        .use(wikiLinkPlugin, {
          files: ['Wiki Link.md'],
        });

      const ast = processor.parse('[[Wiki Link]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('Wiki Link');
        expect(node.data.path).toBe('/Wiki Link');
        expect(node.data.alias).toBe(undefined);
        expect(node.data.existing).toBe(true);
        expect(node.data.hName).toBe('a');
        expect(node.data.hProperties?.className).toBe('internal');
        expect(node.data.hProperties?.href).toBe('/Wiki Link');
        expect(node.data.hChildren?.[0].value).toBe('Wiki Link');
      });
    });

    test("that doesn't have a matching file", () => {
      const processor = unified().use(markdown).use(wikiLinkPlugin);

      const ast = processor.parse('[[New Page]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('New Page');
        expect(node.data.path).toBe('/New Page');
        expect(node.data.alias).toBe(undefined);
        expect(node.data.existing).toBe(false);
        expect(node.data.hName).toBe('a');
        expect(node.data.hProperties?.className).toBe('internal new');
        expect(node.data.hProperties?.href).toBe('/New Page');
        expect(node.data.hChildren?.[0].value).toBe('New Page');
      });
    });

    test('with a heading', () => {
      const processor = unified().use(markdown).use(wikiLinkPlugin);

      const ast = processor.parse('[[Wiki Link#Some Heading]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('Wiki Link#Some Heading');
        expect(node.data.path).toBe('/Wiki Link#some-heading');
        expect(node.data.alias).toBe(undefined);
        expect(node.data.existing).toBe(false);
        expect(node.data.hName).toBe('a');
        expect(node.data.hProperties?.className).toBe('internal new');
        expect(node.data.hProperties?.href).toBe('/Wiki Link#some-heading');
        expect(node.data.hChildren?.[0].value).toBe('Wiki Link#Some Heading');
      });
    });

    test('resolves to shortest path when multiple files match in shortestPossible mode', () => {
      const processor = unified()
        .use(markdown)
        .use(wikiLinkPlugin, {
          files: ['/blog/test.md', '/test.md', '/docs/guide/test.md'],
          format: 'shortestPossible',
        });

      const ast = processor.parse('[[test]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('test');
        expect(node.data.path).toBe('/test');
        expect(node.data.existing).toBe(true);
        expect(node.data.hProperties?.href).toBe('/test');
      });
    });

    test('matches files case-insensitively by default', () => {
      const processor = unified()
        .use(markdown)
        .use(wikiLinkPlugin, {
          files: ['Wiki Link.md'],
        });

      const ast = processor.parse('[[wiki link]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('wiki link');
        expect(node.data.existing).toBe(true);
        expect(node.data.hProperties?.className).toBe('internal');
      });
    });

    test('matches files case-insensitively when explicitly enabled', () => {
      const processor = unified()
        .use(markdown)
        .use(wikiLinkPlugin, {
          files: ['/Blog/Post.md', '/About.mdx'],
          caseInsensitive: true,
        });

      const ast = processor.parse('[[blog/post]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('blog/post');
        expect(node.data.existing).toBe(true);
        expect(node.data.path).toBe('/Blog/Post');
      });
    });

    test('does not match files with different case when case-sensitive', () => {
      const processor = unified()
        .use(markdown)
        .use(wikiLinkPlugin, {
          files: ['Wiki Link.md'],
          caseInsensitive: false,
        });

      const ast = processor.parse('[[wiki link]]');

      expect(select('wikiLink', ast)).not.toEqual(null);

      visit(ast, 'wikiLink', (node: any) => {
        expect(node.value).toBe('wiki link');
        expect(node.data.existing).toBe(false);
        expect(node.data.hProperties?.className).toBe('internal new');
      });
    });

    describe('Parses an embed', () => {
      test('image', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse('![[My Image.jpg]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('My Image.jpg');
          expect(node.data?.path).toEqual('My Image.jpg');
          expect(node.data?.alias).toEqual(undefined);
          expect(node.data?.existing).toEqual(false);
          expect(node.data.hProperties?.className).toBe('internal new');
          expect(node.data.hProperties?.src).toBe('My Image.jpg');
          expect(node.data.hProperties?.alt).toBe('My Image');
        });
      });

      test('urlResolver receives the raw link target', () => {
        const seen: Array<{ filePath: string; target?: string }> = [];
        const urlResolver = (o: {
          filePath: string;
          isEmbed: boolean;
          heading: string;
          target?: string;
        }) => {
          seen.push({ filePath: o.filePath, target: o.target });
          return o.filePath;
        };
        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, { files: ['/report.docx'], urlResolver });
        processor.parse('[[report]] and [[report.docx#Intro]]');
        expect(seen).toEqual([
          { filePath: '/report.docx', target: 'report' },
          { filePath: '/report.docx', target: 'report.docx' },
        ]);
      });

      test('custom urlResolver', () => {
        const urlResolver = ({
          filePath,
          isEmbed,
        }: {
          filePath: string;
          isEmbed: boolean;
        }) => {
          if (!isEmbed) {
            return filePath.replace(/\s+/g, '-').toLowerCase();
          }
          return filePath;
        };

        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, {
            files: ['/assets/My Image.jpg'],
            urlResolver,
          });

        const ast = processor.parse('![[My Image.jpg]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('My Image.jpg');
          expect(node.data?.path).toEqual('/assets/My Image.jpg');
          expect(node.data?.alias).toEqual(undefined);
          expect(node.data?.existing).toEqual(true);
          expect(node.data.hProperties?.className).toBe('internal');
          expect(node.data.hProperties?.src).toBe('/assets/My Image.jpg');
          expect(node.data.hProperties?.alt).toBe('My Image');
        });
      });

      test('video', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse('![[My Video.mp4]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('My Video.mp4');
          expect(node.data?.path).toEqual('My Video.mp4');
          expect(node.data?.alias).toEqual(undefined);
          expect(node.data?.existing).toEqual(false);
          expect(node.data.hName).toBe('video');
          expect(node.data.hProperties?.className).toBe('internal new');
          expect(node.data.hProperties?.src).toBe('My Video.mp4');
          expect(node.data.hProperties?.controls).toBe(true);
        });
      });

      test('video with dimensions', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse('![[My Video.mp4|640x480]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('My Video.mp4');
          expect(node.data?.path).toEqual('My Video.mp4');
          // Alias is cleared when dimensions are parsed
          expect(node.data?.alias).toEqual(undefined);
          expect(node.data?.existing).toEqual(false);
          expect(node.data.hName).toBe('video');
          expect(node.data.hProperties?.className).toBe('internal new');
          expect(node.data.hProperties?.src).toBe('My Video.mp4');
          expect(node.data.hProperties?.controls).toBe(true);
          expect(node.data.hProperties?.['data-fs-width']).toBe('640');
          expect(node.data.hProperties?.['data-fs-height']).toBe('480');
        });
      });

      test('audio', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse('![[My Audio.mp3]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('My Audio.mp3');
          expect(node.data?.path).toEqual('My Audio.mp3');
          expect(node.data?.alias).toEqual(undefined);
          expect(node.data?.existing).toEqual(false);
          expect(node.data.hName).toBe('audio');
          expect(node.data.hProperties?.className).toBe('internal new');
          expect(node.data.hProperties?.src).toBe('My Audio.mp3');
          expect(node.data.hProperties?.controls).toBe(true);
        });
      });

      test('pdf', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse('![[My Document.pdf]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('My Document.pdf');
          expect(node.data?.path).toEqual('My Document.pdf');
          expect(node.data?.alias).toEqual(undefined);
          expect(node.data?.existing).toEqual(false);
          expect(node.data.hName).toBe('iframe');
          expect(node.data.hProperties?.className).toBe('internal new');
          expect(node.data.hProperties?.src).toBe('My Document.pdf');
          expect(node.data.hProperties?.title).toBe('My Document');
        });
      });

      test('youtube url (youtu.be)', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse('![[https://youtu.be/dQw4w9WgXcQ]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toEqual('https://youtu.be/dQw4w9WgXcQ');
          expect(node.data?.existing).toEqual(false);
          expect(node.data.hName).toBe('div');
          expect(node.data.hProperties?.style).toContain('position:relative');
          expect(node.data.hChildren).toHaveLength(1);
          expect(node.data.hChildren[0].tagName).toBe('iframe');
          expect(node.data.hChildren[0].properties.src).toBe(
            'https://www.youtube.com/embed/dQw4w9WgXcQ',
          );
        });
      });

      test('youtube url (youtube.com/watch)', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse(
          '![[https://www.youtube.com/watch?v=dQw4w9WgXcQ]]',
        );

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.data.hName).toBe('div');
          expect(node.data.hChildren[0].properties.src).toBe(
            'https://www.youtube.com/embed/dQw4w9WgXcQ',
          );
        });
      });

      test('youtube url with start time', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse(
          '![[https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s]]',
        );

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.data.hName).toBe('div');
          expect(node.data.hChildren[0].properties.src).toContain('start=42');
          expect(node.data.hChildren[0].properties.src).not.toContain('&t=');
        });
      });

      test('youtube shorts url uses a portrait frame', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse(
          '![[https://www.youtube.com/shorts/dQw4w9WgXcQ?feature=share]]',
        );

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.data.hName).toBe('div');
          expect(node.data.hProperties?.style).toContain('max-width:360px');
          expect(node.data.hProperties?.style).toContain('aspect-ratio:9/16');
          expect(node.data.hProperties?.style).not.toContain('padding-bottom');
          expect(node.data.hChildren[0].properties.src).toBe(
            'https://www.youtube.com/embed/dQw4w9WgXcQ?feature=share',
          );
        });
      });

      test('youtube mobile shorts url (m.youtube.com)', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse(
          '![[https://m.youtube.com/shorts/dQw4w9WgXcQ]]',
        );

        visit(ast, 'embed', (node: any) => {
          expect(node.data.hProperties?.style).toContain('aspect-ratio:9/16');
          expect(node.data.hChildren[0].properties.src).toBe(
            'https://www.youtube.com/embed/dQw4w9WgXcQ',
          );
        });
      });

      test('youtube watch url keeps the landscape frame', () => {
        const processor = unified().use(markdown).use(wikiLinkPlugin);

        const ast = processor.parse(
          '![[https://www.youtube.com/watch?v=dQw4w9WgXcQ]]',
        );

        visit(ast, 'embed', (node: any) => {
          expect(node.data.hProperties?.style).toContain(
            'padding-bottom:56.25%',
          );
        });
      });
    });

    describe('Permalinks', () => {
      test('uses permalink when file matches and permalink is provided', () => {
        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, {
            files: ['blog/my-post.md'],
            permalinks: {
              'blog/my-post.md': '/custom-url',
            },
          });

        const ast = processor.parse('[[blog/my-post]]');

        expect(select('wikiLink', ast)).not.toEqual(null);

        visit(ast, 'wikiLink', (node: any) => {
          expect(node.value).toBe('blog/my-post');
          expect(node.data.path).toBe('/custom-url');
          expect(node.data.existing).toBe(true);
          expect(node.data.hProperties?.href).toBe('/custom-url');
          expect(node.data.hProperties?.className).toBe('internal');
        });
      });

      test('uses permalink with heading when provided', () => {
        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, {
            files: ['blog/my-post.md'],
            permalinks: {
              'blog/my-post.md': '/custom-url',
            },
          });

        const ast = processor.parse('[[blog/my-post#Section]]');

        expect(select('wikiLink', ast)).not.toEqual(null);

        visit(ast, 'wikiLink', (node: any) => {
          expect(node.value).toBe('blog/my-post#Section');
          expect(node.data.path).toBe('/custom-url#Section');
          expect(node.data.existing).toBe(true);
          expect(node.data.hProperties?.href).toBe('/custom-url#Section');
        });
      });

      test('falls back to urlResolver when no permalink is provided', () => {
        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, {
            files: ['blog/my-post.md'],
            permalinks: {
              'other/file.md': '/other-url',
            },
          });

        const ast = processor.parse('[[blog/my-post]]');

        expect(select('wikiLink', ast)).not.toEqual(null);

        visit(ast, 'wikiLink', (node: any) => {
          expect(node.value).toBe('blog/my-post');
          expect(node.data.path).toBe('/blog/my-post');
          expect(node.data.existing).toBe(true);
          expect(node.data.hProperties?.href).toBe('/blog/my-post');
        });
      });

      test('works with shortestPossible format', () => {
        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, {
            files: ['blog/test.md', 'test.md'],
            permalinks: {
              'blog/test.md': '/blog-permalink',
              'test.md': '/test-permalink',
            },
            format: 'shortestPossible',
          });

        const ast = processor.parse('[[test]]');

        expect(select('wikiLink', ast)).not.toEqual(null);

        visit(ast, 'wikiLink', (node: any) => {
          expect(node.value).toBe('test');
          // Should match blog/test.md (shortest path)
          expect(node.data.path).toBe('/test-permalink');
          expect(node.data.existing).toBe(true);
          expect(node.data.hProperties?.href).toBe('/test-permalink');
        });
      });

      test('permalink is applied to embeds', () => {
        const processor = unified()
          .use(markdown)
          .use(wikiLinkPlugin, {
            files: ['assets/image.jpg'],
            permalinks: {
              'assets/image.jpg': '/custom-image-url',
            },
          });

        const ast = processor.parse('![[image.jpg]]');

        expect(select('embed', ast)).not.toEqual(null);

        visit(ast, 'embed', (node: any) => {
          expect(node.value).toBe('image.jpg');
          // Embeds should use the permalink when available
          expect(node.data.path).toBe('/custom-image-url');
          expect(node.data.hProperties?.src).toBe('/custom-image-url');
        });
      });
    });
  });
});
