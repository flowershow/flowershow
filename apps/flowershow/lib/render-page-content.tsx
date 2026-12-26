import { isConvertiblePath } from '@flowershow/core';
import type { Blob } from '@prisma/client';
import { serialize } from 'next-mdx-remote-client/serialize';
import ErrorMessage from '@/components/public/error-message';
import MDXClient from '@/components/public/mdx-client';
import { PageScripts } from '@/components/public/page-scripts';
import type { ImageDimensionsMap } from '@/lib/image-dimensions';
import {
  getMdxOptions,
  processMarkdown,
  protectNonMathDollars,
  protectWikiLinkAliases,
} from '@/lib/markdown';
import { rendersAsMdx } from '@/lib/listing/route';
import { rehypeStaticCopy, renderStaticMdx } from '@/lib/mdx-static';
import { hasStaticMdx } from '@/lib/mdx-static-sites';
import { preprocessMdxForgiving } from '@/lib/preprocess-mdx';
import { processCanvas } from '@/lib/process-canvas';
import type { RemarkChangelogOptions } from '@/lib/remark-changelog';
import type { ListingRenderContext } from '@/lib/remark-listing';
import type { PageMetadata, SiteLookupResult } from '@/server/api/types';
import { api } from '@/trpc/server';

export type RenderPageContentOptions = {
  blob: Blob;
  site: SiteLookupResult;
  content: string | null;
  renderMode: string | undefined;
  siteHostname: string;
  siteFilePaths: string[];
  permalinksMapping: Record<string, string>;
  imageDimensions: ImageDimensionsMap;
  /** Render a single-file changelog (CHANGELOG.md) as a timeline. */
  changelog?: RemarkChangelogOptions;
  /** Site `showTags` config; when `false`, inline `#tags` stay plain text. */
  showTags?: boolean;
  /**
   * Page scripts to load after the content (already gated and resolved with
   * `resolvePageScripts`). Pass only for the page being viewed, never for
   * embedded or listed content.
   */
  scripts?: string[];
  /** Inline list blocks: page number, public URL, locale, whether a page-level listing claimed pagination. */
  listing?: Omit<ListingRenderContext, 'implicit'>;
};

/**
 * Compile a markdown, MDX, canvas or converted Word blob into a React element using the same
 * pipeline as normal site pages. Errors are rendered inline, never thrown.
 */
export async function renderPageContent({
  blob,
  site,
  content,
  renderMode,
  siteHostname,
  siteFilePaths,
  permalinksMapping,
  imageDimensions,
  changelog,
  showTags,
  scripts,
  listing,
}: RenderPageContentOptions): Promise<React.JSX.Element> {
  let compiledContent: React.JSX.Element;

  // A converted Word document's content is its derived Markdown (getBlobContent).
  const isMarkdown = blob.path.endsWith('.md') || isConvertiblePath(blob.path);
  const isMdx = blob.path.endsWith('.mdx');
  const isCanvas = blob.path.endsWith('.canvas');

  if (!isMarkdown && !isMdx && !isCanvas) {
    compiledContent = (
      <ErrorMessage title="Error" message="Unsupported file type" />
    );
  } else if (isCanvas) {
    try {
      const canvasNodeFiles = await resolveCanvasFileReferences(
        [content ?? ''],
        site.id,
        siteFilePaths,
      );
      compiledContent = await processCanvas(content ?? '', {
        siteHostname,
        files: siteFilePaths,
        permalinks: permalinksMapping,
        canvasNodeFiles,
        // Standalone canvas pages render full-bleed (no sidebar/ToC): fill the
        // full-height `.canvas-fullwidth` wrapper rather than the 80vh cap used
        // by inline embeds.
        containerHeight: '100%',
      });
    } catch (error: any) {
      compiledContent = (
        <ErrorMessage title="Error rendering canvas" message={error.message} />
      );
    }
  } else {
    try {
      // Pre-fetch any canvas files referenced in the markdown for inline embeds
      const canvasFiles = await fetchReferencedCanvasFiles(
        content ?? '',
        site.id,
        siteFilePaths,
      );
      const canvasNodeFiles = await resolveCanvasFileReferences(
        Object.values(canvasFiles),
        site.id,
        siteFilePaths,
      );

      // MD or MDX by config and file extension; listing detection uses the same rule
      const useMdRendering = !rendersAsMdx(blob.path, renderMode);

      if (useMdRendering) {
        const preprocessedContent = content
          ? preprocessMdxForgiving(content)
          : '';

        // Process using unified (MD renderer)
        const result = await processMarkdown(preprocessedContent ?? '', {
          files: siteFilePaths,
          filePath: blob.path,
          siteHostname,
          siteId: site.id,
          rootDir: site.rootDir ?? undefined,
          permalinks: permalinksMapping,
          imageDimensions,
          canvasFiles,
          canvasNodeFiles,
          changelog,
          showTags,
          listing,
        });
        compiledContent = scripts?.length ? (
          <>
            {result}
            <PageScripts key={blob.path} srcs={scripts} />
          </>
        ) : (
          result
        );
      } else {
        // Process using next-mdx-remote-client (MDX renderer)
        const mdxOptions = getMdxOptions({
          files: siteFilePaths,
          filePath: blob.path,
          siteHostname,
          siteId: site.id,
          rootDir: site.rootDir ?? undefined,
          permalinks: permalinksMapping,
          canvasFiles,
          canvasNodeFiles,
          changelog,
          showTags,
          listing,
        }) as any;

        let staticTree: unknown = null;
        if (hasStaticMdx(site.id)) {
          // Last, so it sees what the other plugins made of the page
          mdxOptions.mdxOptions.rehypePlugins.push(
            rehypeStaticCopy((tree) => {
              staticTree = tree;
            }),
          );
        }

        const mdxSource = await serialize<PageMetadata>({
          source: protectNonMathDollars(protectWikiLinkAliases(content ?? '')),
          options: mdxOptions,
        });

        if ('error' in mdxSource) {
          compiledContent = (
            <ErrorMessage
              title="Error parsing MDX"
              message={mdxSource.error.message}
              link={{
                href: 'https://flowershow.app/docs/debug-mdx-errors',
                label: 'See how to debug and solve most common MDX errors',
              }}
            />
          );
        } else {
          let fallback: React.JSX.Element | undefined;
          try {
            if (staticTree)
              fallback = renderStaticMdx(staticTree, imageDimensions);
          } catch {
            // No static version: the page appears when the browser renders it.
          }
          compiledContent = (
            <MDXClient
              fallback={fallback}
              mdxSource={mdxSource}
              blob={blob}
              site={site}
              imageDimensions={imageDimensions}
              scripts={scripts}
            />
          );
        }
      }
    } catch (error: any) {
      compiledContent = <ErrorMessage title="Error" message={error.message} />;
    }
  }

  return compiledContent;
}

/**
 * Scan markdown content for .canvas file references and pre-fetch their content.
 * Supports both `![](file.canvas)` and `![[file.canvas]]` syntaxes.
 */
async function fetchReferencedCanvasFiles(
  content: string,
  siteId: string,
  siteFilePaths: string[],
): Promise<Record<string, string>> {
  // Match ![...](*.canvas) and ![[*.canvas]]
  const canvasRefs = new Set<string>();
  const imgPattern = /!\[.*?\]\(([^)]+\.canvas)\)/g;
  const wikiPattern = /!\[\[([^\]]+\.canvas)\]\]/g;

  for (const match of content.matchAll(imgPattern)) {
    if (match[1]) canvasRefs.add(match[1]);
  }
  for (const match of content.matchAll(wikiPattern)) {
    if (match[1]) canvasRefs.add(match[1]);
  }

  if (canvasRefs.size === 0) return {};

  const canvasFiles: Record<string, string> = {};

  // Resolve refs to full blob paths using siteFilePaths
  // siteFilePaths have leading slashes (e.g. "/docs/canvas-demo.canvas")
  const resolvedPaths = new Map<string, string>();
  for (const ref of canvasRefs) {
    // Try exact match first (with leading slash)
    const exactMatch = siteFilePaths.find((p) => p === `/${ref}` || p === ref);
    if (exactMatch) {
      resolvedPaths.set(ref, exactMatch.replace(/^\//, ''));
      continue;
    }
    // Try basename match
    const basenameMatch = siteFilePaths.find((p) => p.endsWith(`/${ref}`));
    if (basenameMatch) {
      resolvedPaths.set(ref, basenameMatch.replace(/^\//, ''));
    }
  }

  await Promise.all(
    [...resolvedPaths.entries()].map(async ([ref, blobPath]) => {
      try {
        const blob = await api.site.getBlobByPath
          .query({ siteId, path: blobPath })
          .catch(() => null);

        if (blob) {
          const blobContent = await api.site.getBlobContent
            .query({ id: blob.id })
            .catch(() => null);

          if (blobContent) {
            canvasFiles[ref] = blobContent;
            canvasFiles[blobPath] = blobContent;
          }
        }
      } catch {
        // Skip canvas files that can't be fetched
      }
    }),
  );

  return canvasFiles;
}

/**
 * Extract .md file references from canvas JSON strings and fetch their contents.
 */
async function resolveCanvasFileReferences(
  canvasJsons: string[],
  siteId: string,
  siteFilePaths: string[],
): Promise<Record<string, string>> {
  const mdFileRefs = new Set<string>();

  for (const canvasJson of canvasJsons) {
    try {
      const parsed = JSON.parse(canvasJson);
      for (const node of parsed.nodes ?? []) {
        if (
          node.type === 'file' &&
          typeof node.file === 'string' &&
          node.file.endsWith('.md')
        ) {
          mdFileRefs.add(node.file);
        }
      }
    } catch {
      // Skip unparseable canvas files
    }
  }

  if (mdFileRefs.size === 0) return {};

  const canvasNodeFiles: Record<string, string> = {};

  await Promise.all(
    [...mdFileRefs].map(async (filePath) => {
      try {
        const matchPath = siteFilePaths.find(
          (p) =>
            p === `/${filePath}` ||
            p === filePath ||
            p.endsWith(`/${filePath}`),
        );
        if (!matchPath || !matchPath.endsWith('.md')) return;

        const blob = await api.site.getBlobByPath
          .query({ siteId, path: matchPath.replace(/^\//, '') })
          .catch(() => null);
        if (!blob) return;

        const blobContent = await api.site.getBlobContent
          .query({ id: blob.id })
          .catch(() => null);
        if (blobContent) {
          canvasNodeFiles[filePath] = blobContent;
          canvasNodeFiles[matchPath] = blobContent;
        }
      } catch {
        // Skip files that can't be fetched
      }
    }),
  );

  return canvasNodeFiles;
}
