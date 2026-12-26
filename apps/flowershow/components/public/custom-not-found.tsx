import { NOT_FOUND_PAGE_FILES } from '@flowershow/core';
import { DefaultNotFound } from '@/components/public/default-not-found';
import { BlogLayout } from '@/components/public/layouts/blog';
import { PageChromeMarker } from '@/components/public/page-chrome-marker';
import { generateScopedCss } from '@/lib/generate-scoped-css';
import type { ImageDimensionsMap } from '@/lib/image-dimensions';
import { resolvePageChrome } from '@/lib/page-chrome';
import { renderPageContent } from '@/lib/render-page-content';
import { env } from '@/env.mjs';
import { frontmatterText } from '@/lib/utils';
import type { PageMetadata, SiteLookupResult } from '@/server/api/types';
import { api } from '@/trpc/server';

/**
 * The site's own not-found page (root `404.md` / `404.mdx`), or the default
 * one. Never throws: a broken 404 page must not turn a 404 into an error.
 */
export async function CustomNotFound({
  site,
}: {
  site: SiteLookupResult | null;
}) {
  const page = site ? await renderCustomPage(site).catch(() => null) : null;
  return page ?? <DefaultNotFound />;
}

async function renderCustomPage(site: SiteLookupResult) {
  // Found by file, not by the /404 URL: a permalink or `404/README.md` cannot
  // take its place, and a site without one costs no lookup on a miss.
  const siteFilePaths = await api.site.getAllBlobPaths.query({
    siteId: site.id,
  });
  const path = NOT_FOUND_PAGE_FILES.find((file) =>
    siteFilePaths.some((p) => p.replace(/^\//, '') === file),
  );
  if (!path) return null;

  const blob = await api.site.getBlobByPath.query({ siteId: site.id, path });
  const metadata = blob.metadata as PageMetadata | null;
  if (metadata?.publish === false) return null;

  const [content, siteConfig, permalinks, imageDimensions] = await Promise.all([
    api.site.getBlobContent.query({ id: blob.id }),
    api.site.getConfig.query({ siteId: site.id }).catch(() => null),
    api.site.getPermalinksMapping.query({ siteId: site.id }).catch(() => ({})),
    api.site.getImageDimensionsMap
      .query({ siteId: site.id })
      .catch(() => ({}) as ImageDimensionsMap),
  ]);

  const [compiled, scopedCss] = await Promise.all([
    renderPageContent({
      blob,
      site,
      content,
      renderMode: metadata?.syntaxMode ?? siteConfig?.syntaxMode,
      siteHostname:
        site.customDomain ?? `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`,
      siteFilePaths,
      permalinksMapping: permalinks,
      imageDimensions,
      showTags: siteConfig?.showTags ?? true,
    }),
    generateScopedCss(content ?? '', '#mdxpage'),
  ]);

  const plain = metadata?.layout === 'plain';
  const body = (
    <div
      className={plain ? 'rendered-mdx is-plain' : 'rendered-mdx'}
      id="mdxpage"
    >
      {compiled}
    </div>
  );

  return (
    <div className="not-found-page">
      <style dangerouslySetInnerHTML={{ __html: scopedCss.css }} />
      <PageChromeMarker {...resolvePageChrome(metadata, siteConfig)} />
      {plain ? (
        body
      ) : (
        <div className="layout-inner">
          <div className="layout-inner-center">
            <main className="page-main">
              <BlogLayout title={frontmatterText(metadata?.title) ?? ''}>
                {body}
              </BlogLayout>
            </main>
          </div>
        </div>
      )}
    </div>
  );
}
