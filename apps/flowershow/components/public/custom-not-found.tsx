import { isNotFoundPageFile } from '@flowershow/core';
import { DefaultNotFound } from '@/components/public/default-not-found';
import { BlogLayout } from '@/components/public/layouts/blog';
import { generateScopedCss } from '@/lib/generate-scoped-css';
import type { ImageDimensionsMap } from '@/lib/image-dimensions';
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
  const blob = await api.site.getBlob.query({ siteId: site.id, slug: '/404' });
  const metadata = blob.metadata as PageMetadata | null;
  if (!isNotFoundPageFile(blob.path) || metadata?.publish === false) {
    return null;
  }

  const [content, siteConfig, siteFilePaths, permalinks, imageDimensions] =
    await Promise.all([
      api.site.getBlobContent.query({ id: blob.id }),
      api.site.getConfig.query({ siteId: site.id }).catch(() => null),
      api.site.getAllBlobPaths.query({ siteId: site.id }),
      api.site.getPermalinksMapping
        .query({ siteId: site.id })
        .catch(() => ({})),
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

  const body = (
    <div className="rendered-mdx" id="mdxpage">
      {compiled}
    </div>
  );

  return (
    <div className="not-found-page">
      <style dangerouslySetInnerHTML={{ __html: scopedCss.css }} />
      {metadata?.layout === 'plain' ? (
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
