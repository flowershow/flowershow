import { isMembersOnly, isRestricted } from '@/lib/privacy-mode';
import {
  frontmatterTags,
  isConvertiblePath,
  isFilePagePath,
  isMarkdownLikePage,
  isNotFoundPageFile,
  isSiteChromeFile,
  normalizeAuthors,
  tagFromHref,
} from '@flowershow/core';
import type { GiscusProps } from '@giscus/react';
import clsx from 'clsx';
import { CodeIcon, EditIcon } from 'lucide-react';
import { TRPCError } from '@trpc/server';
import Link from 'next/link';
import { Suspense } from 'react';
import { notFound, permanentRedirect, redirect } from 'next/navigation';
import PageAnnotations from '@/components/public/annotations/page-annotations';
import CanvasEnhancer from '@/components/public/canvas-enhancer';
import { PageScripts } from '@/components/public/page-scripts';
import Comments from '@/components/public/comments';
import { CsvFilePage, PdfFilePage } from '@/components/public/file-page';
import Hero from '@/components/public/hero';
import { PageActions } from '@/components/public/page-actions';
import { PageChromeMarker } from '@/components/public/page-chrome-marker';
import { BlogLayout } from '@/components/public/layouts/blog';
import { PostLayout, PostNav } from '@/components/public/layouts/post';
import { PostFooterSection } from '@/components/public/layouts/post-footer';
import {
  SidebarDesktop,
  SidebarMobileNav,
  SiteContentsMenu,
} from '@/components/public/sidebar';
import TableOfContents from '@/components/public/table-of-contents';
import TocInline from '@/components/public/toc-inline';
import TocRail from '@/components/public/toc-rail';
import { env } from '@/env.mjs';
import { isAnnotationsEnabled } from '@/lib/annotations/enabled';
import { getConfig } from '@/lib/app-config';
import { type Node, withoutDrafts } from '@/lib/build-site-tree';
import {
  Feature,
  isFeatureEnabled,
  isSocialCardsEnabled,
} from '@/lib/feature-flags';
import {
  buildSocialMetadata,
  resolvePageSocialImage,
  socialText,
} from '@/lib/social-preview';
import type { SiteConfig } from '@/components/types';
import { loadProtectedCardSource } from '@/lib/protected-card-source';
import { loadCardImages } from '@/lib/social-card-images';
import { generateScopedCss } from '@/lib/generate-scoped-css';
import { getSite } from '@/lib/get-site';
import { getSiteUrl } from '@/lib/get-site-url';
import { notFoundSignal } from '@/lib/not-found-signal';
import { resolvePageChrome } from '@/lib/page-chrome';
import { displayDescription } from '@/lib/page-description';
import { displayTitle } from '@/lib/page-title';
import { resolveHeroConfig } from '@/lib/hero-config';
import { hasOwnHeading } from '@/lib/hero-heading';
import type { ImageDimensionsMap } from '@/lib/image-dimensions';
import { isEmoji } from '@/lib/is-emoji';
import { ChangelogEntryPage } from '@/components/public/changelog/changelog-entry-page';
import { ChangelogIndexPage } from '@/components/public/changelog/changelog-index-page';
import {
  TagIndexPage,
  TagListingPage,
} from '@/components/public/tags/tag-views';
import {
  dirOf,
  isChangelogDir,
  isChangelogDirName,
  isFolderIndexPath,
  parsePageParam,
} from '@/lib/changelog';
import { resolveChangelogContext } from '@/lib/changelog-context';
import { hasVersionSections } from '@/lib/changelog-file';
import { anonRobots } from '@/lib/anonymous-site';
import { isPrPreview } from '@/lib/pr-previews/is-preview';
import { pageHeaderBreadcrumbs } from '@/lib/breadcrumbs';
import { readingTime } from '@/lib/reading-time';
import { resolvePageScripts } from '@/lib/page-scripts';
import { renderPageContent } from '@/lib/render-page-content';
import { ListingPage } from '@/components/public/listing/listing-page';
import { VirtualListingPage } from '@/components/public/listing/virtual-listing-page';
import { resolveLastUpdated } from '@/lib/last-updated';
import { resolveLocale } from '@/lib/listing/dates';
import {
  listingPaginatesByPage,
  renderPageListing,
  resolveMetadataListingRoute,
} from '@/lib/listing/page-listing';
import { listingCanonical, pageFromSearchParam } from '@/lib/listing/paginate';
import {
  countTocHeadings,
  hasIntroText,
  hasPaginatingBlock,
  hasTocHeadings,
  isAutoListingDirName,
  type ListingRoute,
  listingFeedUrl,
  mayBeListingRoute,
  resolveListingRoute,
} from '@/lib/listing/route';
import { isDraft } from '@/lib/listing/rules';
import { resolvePostHero } from '@/lib/post/hero';
import { loadPostRouteInputs } from '@/lib/post/hosts';
import {
  linkCollectionCrumb,
  mayBePost,
  type PostRoute,
  postFiles,
  resolvePostRoute,
} from '@/lib/post/route';
import { resolveConfigRedirect } from '@/lib/config-redirect';
import { resolveContentLink } from '@/lib/resolve-link';
import { buildPageTitle, resolveSiteName } from '@/lib/site-config';
import { ensureLeadingSlash } from '@/lib/utils';
import type { PageMetadata, SiteLookupResult } from '@/server/api/types';
import { resolveTocStyle, styleOf } from '@/lib/toc-style';
import { pageLayout, resolveLayout } from '@/lib/layout';
import { adjacentPages } from '@/lib/page-sequence';
import { api } from '@/trpc/server';
import BacklinksPanel from './_components/backlinks-panel';
import { GraphInline, GraphSidePanel } from './_components/graph-view';
import UrlNormalizer from './_components/url-normalizer';

const config = getConfig();

interface RouteParams {
  user: string;
  project: string;
  slug?: string[];
}

export async function generateMetadata(props: {
  params: Promise<RouteParams>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await props.params;
  const projectName = decodeURIComponent(params.project);
  const userName = decodeURIComponent(params.user);
  const slug = params.slug ? '/' + params.slug.join('/') : '/';
  const decodedSlug = slug.replace(/%20/g, '+');

  const site = await getSite(userName, projectName);
  const siteUrl = getSiteUrl(site);

  const siteConfig = await api.site.getConfig
    .query({
      siteId: site.id,
    })
    .catch(() => null);
  const showTags = siteConfig?.showTags ?? true;

  // For anonymous sites, handle case where blob might not be ready yet
  const blob = await api.site.getBlob
    .query({
      siteId: site.id,
      slug: decodedSlug,
    })
    .catch(() => {
      // No page here: a configured redirect applies before any fallback.
      redirectIfConfigured(siteConfig, decodedSlug);
      // For anonymous sites, return null instead of throwing 404
      // This allows the page to render even if metadata isn't ready
      if (userName === 'anon') {
        return null;
      }
      // README-less changelog folders render a generated index page
      if (isChangelogDirName(decodedSlug)) {
        return null;
      }
      // README-less blog/posts folders render a generated listing page
      if (isAutoListingDirName(decodedSlug)) {
        return null;
      }
      // Virtual tag pages have no Blob — let them render their own metadata,
      // unless the site has tags disabled, in which case they 404.
      if (
        showTags &&
        (decodedSlug === '/tags' || decodedSlug.startsWith('/tags/'))
      ) {
        return null;
      }
      notFound();
    });

  const metadata = blob?.metadata as PageMetadata | null;
  const annotationsOn = blob
    ? isAnnotationsEnabled({
        site,
        siteConfig,
        pageMetadata: metadata,
        pagePath: blob.path,
      })
    : false;
  const isChangelogFallback = !blob && isChangelogDirName(decodedSlug);
  const isTagIndexRoute = showTags && !blob && decodedSlug === '/tags';
  const isTagListingRoute =
    showTags && !blob && decodedSlug.startsWith('/tags/');

  // workaround (?) to "not publish" files marked with `publish: false`
  // it's needed atm as Inngest sync function doesn't parse frontmatter, and so it uploads to R2
  // and creates a basic Blob record for every single file (parsing is done later in Cloudflare Queues, but not worth removing them there at least for no)
  if (metadata?.publish === false) {
    notFound();
  }
  // Reserved site-chrome files (`_footer.html`, `_navbar.html`) are never pages (defence in
  // depth: getBlob already skips them).
  if (blob && isSiteChromeFile(blob.path)) {
    notFound();
  }

  // Page-level listings (layout: list, zero-config) and pages with a paginating
  // inline block are self-canonical per page; SitePage 404s past the last
  // page. The body is loaded only for an auto listing (a README with its own
  // block is not one) or on ?page=2+, so SitePage and this agree. Ordinary
  // pages skip the site path query (mayBeListingRoute is false for them).
  let bodyPromise: Promise<string | null> | undefined;
  const loadBody = () =>
    (bodyPromise ??= blob
      ? api.site.getBlobContent.query({ id: blob.id }).catch(() => null)
      : Promise.resolve(null));
  // A file page (PDF, CSV, TSV) has no Markdown body: never a listing, never loaded.
  const listingCandidate =
    !(blob && isFilePagePath(blob.path)) &&
    mayBeListingRoute({
      slug: decodedSlug,
      blobPath: blob?.path ?? null,
      metadata: (metadata as Record<string, unknown> | null) ?? null,
    });
  const siteFilePaths = listingCandidate
    ? ((await api.site.getAllBlobPaths
        .query({ siteId: site.id })
        .catch(() => null)) ?? [])
    : [];
  const listingRoute: ListingRoute = !listingCandidate
    ? { kind: 'none' }
    : await resolveMetadataListingRoute(
        {
          slug: decodedSlug,
          blob: blob ? { path: blob.path } : null,
          metadata: (metadata as Record<string, unknown> | null) ?? null,
          siteFilePaths,
          changelogKind: isChangelogFallback ? 'index' : null,
          renderMode: metadata?.syntaxMode ?? siteConfig?.syntaxMode,
        },
        loadBody,
      );
  const pageParam = (await props.searchParams)?.page;
  // A changelog index pages its timeline by ?page= (its intro's blocks are
  // fixed), so each page is its own canonical whatever the intro holds
  const isChangelogIndex =
    isChangelogFallback ||
    (!!blob &&
      isFolderIndexPath(blob.path) &&
      isChangelogDir(dirOf(blob.path), metadata));
  const paginatesByPage =
    isChangelogIndex ||
    listingPaginatesByPage(listingRoute) ||
    (!!blob &&
      isMarkdownLikePage(blob.path) &&
      pageFromSearchParam(pageParam) > 1 &&
      hasPaginatingBlock((await loadBody()) ?? ''));
  const noindex = isDraft(metadata as Record<string, unknown> | null);

  const siteName = resolveSiteName(siteConfig, site.projectName);
  const tagListingTitle = isTagListingRoute
    ? `#${tagFromHref(decodedSlug.slice('/tags/'.length))}`
    : undefined;
  const title = buildPageTitle(
    displayTitle(metadata, decodedSlug, siteName) ??
      (isChangelogFallback
        ? 'Changelog'
        : isTagIndexRoute
          ? 'Tags'
          : (tagListingTitle ??
            (listingRoute.kind === 'virtual'
              ? listingRoute.title
              : undefined))),
    siteName,
  );
  const description = metadata?.description ?? siteConfig?.description;
  const url = decodedSlug !== '/' ? `${siteUrl}${decodedSlug}` : `${siteUrl}/`;

  let faviconUrl: string = config.favicon;
  if (isFeatureEnabled(Feature.NoBranding, site) && siteConfig?.favicon) {
    faviconUrl = isEmoji(siteConfig.favicon)
      ? `data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>${siteConfig.favicon}</text></svg>`
      : siteConfig.favicon;
  }

  // Protected sites: the route builds the card from DB config + plan only
  // (tRPC withholds plan without access), so read them the same way. With
  // cards off there is no card to match, so skip the extra DB read.
  const cardsEnabled = isSocialCardsEnabled();
  const protectedSource =
    cardsEnabled && isRestricted(site.privacyMode)
      ? await loadProtectedCardSource(site.id)
      : null;

  // The card's picture, resolved exactly as the /_og route does (same `v`).
  const cardImages =
    cardsEnabled && !isRestricted(site.privacyMode)
      ? await loadCardImages({ siteId: site.id, siteUrl, blob, siteConfig })
      : { pageImage: null, siteImage: null };

  // The card's fonts and colours (custom.css), read as the /_og route does.
  const customStyle =
    cardsEnabled && !isRestricted(site.privacyMode)
      ? await api.site.getCustomStylesheet
          .query({ siteId: site.id })
          .then((s) => s?.card ?? null)
          .catch(() => null)
      : null;

  const image = resolvePageSocialImage({
    cardsEnabled,
    isPremium: isFeatureEnabled(Feature.NoBranding, site),
    site: { ...site, plan: protectedSource?.plan ?? site.plan },
    siteConfig,
    dbConfig: protectedSource?.dbConfig ?? null,
    blob,
    siteUrl,
    slug,
    legacyThumbnail: config.thumbnail,
    ...cardImages,
    customStyle,
  });

  return {
    title,
    description,
    icons: faviconUrl ? [{ url: faviconUrl }] : undefined,
    // PASSWORD sites: og/twitter text is the site name only (the HTML title/description above stay as they are).
    ...buildSocialMetadata({
      ...socialText({
        isProtected: isRestricted(site.privacyMode),
        title,
        description,
        siteConfig: protectedSource ? protectedSource.dbConfig : siteConfig,
        projectName: site.projectName,
      }),
      url,
      image,
    }),
    alternates: {
      canonical: listingCanonical(url, paginatesByPage, pageParam),
      ...(siteConfig?.enableRss && {
        types: {
          'application/rss+xml': `${siteUrl}/rss.xml`,
        },
      }),
    },
    // metadataBase: new URL(siteUrl),
    // Open review pages stay out of search results.
    // Drafts too.
    ...(annotationsOn || noindex
      ? { robots: { index: false, follow: false } }
      : {}),
    // A preview's address is unlisted: links out don't send it on.
    ...(isPrPreview(site) ? { referrer: 'same-origin' as const } : {}),
    // Last, so nothing can override it: temporary sites are never indexed.
    ...anonRobots(site),
  };
}

type SitePageProps = {
  params: Promise<RouteParams>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SitePage(props: SitePageProps) {
  // not-found.tsx waits on this: it must be resolved on every way out
  const signal = notFoundSignal();
  let site: SiteLookupResult | undefined;
  let missing: SiteLookupResult | null = null;
  try {
    return await renderSitePage(props, (found) => {
      site = found;
    });
  } catch (error) {
    // notFound() (a redirect or error lands here too, and shows no 404)
    missing = site ?? null;
    throw error;
  } finally {
    signal.resolve(missing);
  }
}

async function renderSitePage(
  props: SitePageProps,
  onSite: (site: SiteLookupResult) => void,
) {
  const params = await props.params;
  const projectName = decodeURIComponent(params.project);
  const userName = decodeURIComponent(params.user);
  const slug = params.slug ? '/' + params.slug.join('/') : '/';
  const decodedSlug = slug.replace(/%20/g, '+');

  const site = await getSite(userName, projectName);
  onSite(site);
  const siteHostname =
    site.customDomain ?? `${site.subdomain}.${env.NEXT_PUBLIC_SITE_DOMAIN}`;

  const siteConfig = await api.site.getConfig
    .query({
      siteId: site.id,
    })
    .catch(() => null);

  // When tags are disabled, inline `#tag` pills, the frontmatter tag row, and
  // the virtual `/tags` pages are all suppressed. Defaults to on.
  const showTags = siteConfig?.showTags ?? true;

  const siteFilePaths = await api.site.getAllBlobPaths
    .query({
      siteId: site.id,
    })
    .catch(() => {
      notFound();
    });

  const permalinksMapping = await api.site.getPermalinksMapping
    .query({
      siteId: site.id,
    })
    .catch(() => ({}));

  const imageDimensions = await api.site.getImageDimensionsMap
    .query({ siteId: site.id })
    .catch(() => ({}) as ImageDimensionsMap);

  const blob = await api.site.getBlob
    .query({
      siteId: site.id,
      slug: decodedSlug,
    })
    .catch(() => null);

  // Redirects apply only where no page is published, so a stale rule can't
  // hide a live page.
  if (!blob) redirectIfConfigured(siteConfig, decodedSlug);

  if (blob && isSiteChromeFile(blob.path)) {
    notFound();
  }
  // `/404` is itself a real 404 (showing the custom page); `publish: false`
  // pages are refused here too, so the 404 knows its site.
  if (
    blob &&
    (isNotFoundPageFile(blob.path) ||
      (blob.metadata as PageMetadata | null)?.publish === false)
  ) {
    notFound();
  }

  // Page-level `showNavbar`/`showFooter` (falling back to site config) hide
  // the layout's navbar/footer via a marker + CSS :has() (default-theme.css).
  const chromeMarker = (
    <PageChromeMarker
      {...resolvePageChrome(blob?.metadata as PageMetadata | null, siteConfig)}
    />
  );

  let changelog = await resolveChangelogContext({
    slug: decodedSlug,
    blob: blob
      ? { path: blob.path, metadata: blob.metadata as PageMetadata | null }
      : null,
    siteFilePaths,
    getFolderIndexMetadata: async (dir) => {
      const match = ['index.md', 'index.mdx', 'README.md', 'README.mdx']
        .map((f) => `${dir}/${f}`)
        .find((c) => siteFilePaths.some((p) => p.replace(/^\//, '') === c));
      if (!match) return null;
      const indexBlob = await api.site.getBlobByPath
        .query({ siteId: site.id, path: match })
        .catch(() => null);
      return (indexBlob?.metadata as PageMetadata | null) ?? null;
    },
  });
  const changelogPage =
    changelog?.kind === 'index'
      ? parsePageParam((await props.searchParams).page)
      : null;
  if (changelog?.kind === 'index' && changelogPage === null) {
    notFound();
  }

  const listingPageNumber = pageFromSearchParam(
    (await props.searchParams).page,
  );
  const locale = resolveLocale(
    (blob?.metadata as PageMetadata | null)?.locale,
    siteConfig?.locale,
  );

  // A changelog folder without a README/index still gets its timeline page
  if (!blob) {
    // Tag pages are virtual fallbacks rendered only when no Blob exists at the
    // path, so real user content at /tags or /tags/... always wins. Mirrors the
    // changelog virtual-page pattern. See ADR-0012. Suppressed when the site has
    // tags disabled (showTags: false), in which case these paths fall through to
    // a 404 like any other missing page.
    if (showTags && decodedSlug === '/tags') {
      return (
        <>
          <UrlNormalizer />
          {chromeMarker}
          <div className="layout-inner">
            <div className="layout-inner-center">
              <main className="page-main">
                <TagIndexPage siteId={site.id} />
              </main>
            </div>
          </div>
        </>
      );
    }
    if (showTags && decodedSlug.startsWith('/tags/')) {
      // The slug stays percent-encoded here (see decodedSlug above), but tags are
      // stored/matched by their decoded display value, so decode to round-trip
      // with tagToHref's encodeURIComponent. Matches generateMetadata's decode.
      const tag = tagFromHref(decodedSlug.slice('/tags/'.length));
      return (
        <>
          <UrlNormalizer />
          {chromeMarker}
          <div className="layout-inner">
            <div className="layout-inner-center">
              <main className="page-main">
                <TagListingPage siteId={site.id} tag={tag} />
              </main>
            </div>
          </div>
        </>
      );
    }

    const virtualRoute = resolveListingRoute({
      slug: decodedSlug,
      blob: null,
      metadata: null,
      content: '',
      siteFilePaths,
      changelogKind: changelog?.kind ?? null,
    });
    if (virtualRoute.kind === 'virtual') {
      let paginated: { page: number; pageCount: number } | undefined;
      const listing = await renderPageListing({
        site,
        filePath: `${virtualRoute.dir}/index.md`,
        siteHostname,
        siteFilePaths,
        permalinks: permalinksMapping,
        route: virtualRoute,
        page: listingPageNumber,
        publicUrl: decodedSlug,
        locale,
        onPaginate: (info) => {
          paginated = info;
        },
      });
      if (isPastLastPage(paginated)) notFound();
      return (
        <>
          <UrlNormalizer />
          {chromeMarker}
          <div className="layout-inner">
            <div
              className="layout-inner-center listing-layout"
              data-view="list"
            >
              <main className="page-main">
                <VirtualListingPage
                  title={virtualRoute.title}
                  listing={listing}
                  view="list"
                  feedUrl={listingFeedUrl(virtualRoute, siteConfig?.enableRss)}
                />
              </main>
            </div>
          </div>
        </>
      );
    }

    if (changelog?.kind !== 'index') notFound();
    return (
      <>
        <UrlNormalizer />
        {chromeMarker}
        <div className="layout-inner">
          <div className="layout-inner-center">
            <main className="page-main">
              <ChangelogIndexPage
                site={site}
                dir={changelog.dir}
                page={changelogPage!}
                title="Changelog"
                renderMode={siteConfig?.syntaxMode}
                siteHostname={siteHostname}
                siteFilePaths={siteFilePaths}
                permalinksMapping={permalinksMapping}
                showTags={showTags}
                imageDimensions={imageDimensions}
              />
            </main>
          </div>
        </div>
      </>
    );
  }

  // Handle Obsidian permalink redirects
  if (blob?.permalink) {
    // If current path doesn't match the permalink, redirect to permalink
    if (decodedSlug !== blob.permalink) {
      const redirectUrl = blob.permalink;

      return permanentRedirect(redirectUrl);
    }
  }

  // Post pages: the folder hosts' frontmatter (one cached query) loads while
  // the body does. A failed lookup means "not a post", never a guess.
  const postFileIndex = postFiles(siteFilePaths);
  const postInputs =
    isMarkdownLikePage(blob.path) &&
    mayBePost(blob.metadata as Record<string, unknown> | null)
      ? loadPostRouteInputs(
          site.id,
          blob.path,
          postFileIndex,
          site.rootDir ?? undefined,
        )
      : Promise.resolve(null);

  // A file page (PDF, CSV, TSV): the file is the page, shown in a viewer. It has no
  // Markdown body, so none is loaded or rendered (no ToC, listing, raw link).
  const isFilePage = isFilePagePath(blob.path);
  const filePage = isFilePage
    ? {
        extension: blob.path.split('.').pop()!.toLowerCase(),
        // The file's own URL, as `![[x.pdf]]` embeds use it
        src: resolveContentLink({ target: blob.path, siteHostname }),
      }
    : null;

  // getBlob is cached, so it can still return a page whose Blob row was just
  // deleted (unpublished or deleted in the last minute: the publish can
  // revalidate before the worker drops the row). That page is gone: render
  // 404, not the error page.
  const pageContent = isFilePage
    ? null
    : await api.site.getBlobContent
        .query({ id: blob.id })
        .catch((error: Error) => {
          // The RSC link wraps the procedure's TRPCError as the client error's cause
          if (
            error.cause instanceof TRPCError &&
            error.cause.code === 'NOT_FOUND'
          ) {
            notFound();
          }
          throw error;
        });

  const metadata = blob.metadata as PageMetadata | null; // TODO types
  const pageTitle = displayTitle(
    metadata,
    decodedSlug,
    resolveSiteName(siteConfig, site.projectName),
  );

  // A CHANGELOG.md with no version headings is just a normal page
  if (changelog?.kind === 'file' && !hasVersionSections(pageContent ?? '')) {
    changelog = null;
  }

  const isCanvas = blob.path.endsWith('.canvas');
  const isHtml = blob.path.endsWith('.html');
  const renderMode = metadata?.syntaxMode ?? siteConfig?.syntaxMode;

  if (isHtml) {
    redirect(`/${blob.path}`);
  }

  // Annotations: Markdown pages only (the rule also excludes .canvas/.html).
  // Same rule as noindex and the API, so every eligible page gets the overlay.
  // `rootId` is the element whose text can be annotated: on layout pages that is
  // <main>, so the title and description in the page header are included.
  const annotationsOverlay = (rootId: string) =>
    isAnnotationsEnabled({
      site,
      siteConfig,
      pageMetadata: metadata,
      pagePath: blob.path,
    }) ? (
      <PageAnnotations
        rootId={rootId}
        siteId={site.id}
        pagePath={blob.path}
        membersOnly={isMembersOnly(site.privacyMode)}
        manageUrl={`${
          env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
          env.NEXT_PUBLIC_VERCEL_ENV === 'preview'
            ? 'https'
            : 'http'
        }://${env.NEXT_PUBLIC_CLOUD_DOMAIN}/site/${site.id}/annotations`}
      />
    ) : null;

  // Premium: per-page `scripts` frontmatter, gated and resolved server-side.
  const pageScripts = isFeatureEnabled(Feature.PageScripts, site)
    ? resolvePageScripts(metadata?.scripts, {
        pagePath: blob.path,
        siteFilePaths,
      })
    : [];

  // Page-level listings (layout: list, zero-config) render outside the page's
  // MDX tree through the .md pipeline, so they are server-rendered (tech M6).
  const listingRoute: ListingRoute = isFilePage
    ? { kind: 'none' }
    : resolveListingRoute({
        slug: decodedSlug,
        blob: { path: blob.path },
        metadata: (metadata as Record<string, unknown> | null) ?? null,
        content: pageContent ?? '',
        siteFilePaths,
        changelogKind: changelog?.kind ?? null,
        renderMode,
      });
  const pageLevelRoute =
    listingRoute.kind === 'page' && !changelog ? listingRoute : null;
  const listingPublicUrl = ensureLeadingSlash(
    blob.permalink || blob.appPath || blob.path,
  );

  // The one paginating listing (page-level or inline) reports its page, so a
  // page past its last page is a 404, as on the changelog
  let paginated: { page: number; pageCount: number } | undefined;
  const onPaginate = (info: { page: number; pageCount: number }) => {
    paginated = info;
  };
  const compiledContent = isFilePage
    ? null
    : await renderPageContent({
        blob,
        site,
        content: pageContent,
        renderMode,
        siteHostname,
        siteFilePaths,
        permalinksMapping,
        imageDimensions,
        changelog:
          changelog?.kind === 'file' ? { title: pageTitle } : undefined,
        showTags,
        scripts: pageScripts,
        listing: {
          page: listingPageNumber,
          publicUrl: listingPublicUrl,
          locale,
          paginationClaimed: pageLevelRoute?.pageSize != null,
          // A changelog index's `?page=` is the timeline's: its intro's blocks are fixed
          ...(changelog?.kind === 'index' ? { static: true } : { onPaginate }),
        },
      });
  const pageListing = pageLevelRoute
    ? await renderPageListing({
        site,
        filePath: blob.path,
        siteHostname,
        siteFilePaths,
        permalinks: permalinksMapping,
        route: pageLevelRoute,
        page: listingPageNumber,
        publicUrl: listingPublicUrl,
        pageTitle,
        locale,
        onPaginate,
      })
    : null;
  if (isPastLastPage(paginated)) notFound();

  const scopedCss = isFilePage
    ? { css: '' }
    : await generateScopedCss(pageContent ?? '', '#mdxpage');

  // Standalone canvas pages get a dedicated full-width layout: the site header
  // and footer (from the parent layout) stay, but the sidebar, ToC, and prose
  // max-width are dropped so the canvas fills the width of the page.
  if (isCanvas) {
    return (
      <>
        <style
          id="unocss-mdx"
          dangerouslySetInnerHTML={{
            __html: scopedCss.css,
          }}
        />
        <UrlNormalizer />
        {chromeMarker}
        <div className="canvas-fullwidth">
          <div className="rendered-mdx is-canvas" id="mdxpage">
            {compiledContent}
          </div>
        </div>
        <CanvasEnhancer />
      </>
    );
  }

  if (metadata?.layout === 'plain') {
    return (
      <>
        <style
          id="unocss-mdx"
          dangerouslySetInnerHTML={{
            __html: scopedCss.css,
          }}
        />
        <UrlNormalizer />
        {chromeMarker}
        {annotationsOverlay('mdxpage')}
        <div className="rendered-mdx is-plain" id="mdxpage">
          {compiledContent}
        </div>
        <CanvasEnhancer />
      </>
    );
  }

  // Post pages (docs/plans/2026-10-11-post-page-layout.md): items of a blog/posts
  // folder or a `layout: list` folder, or `layout: post`. Never a page-level
  // listing or a changelog page; the host frontmatter is one cached query.
  const postRouteInputs = await postInputs;
  const postRoute: PostRoute =
    !changelog && !pageLevelRoute && postRouteInputs
      ? resolvePostRoute({
          pagePath: blob.path,
          metadata: metadata as Record<string, unknown> | null,
          files: postFileIndex,
          hosts: postRouteInputs.hosts,
          datedShare: postRouteInputs.datedShare,
          rootDir: site.rootDir ?? undefined,
        })
      : { kind: 'none' };
  const isPost = postRoute.kind === 'post';
  const postTags = frontmatterTags(metadata as Record<string, unknown> | null);

  // Frontmatter `authors` is user-controlled: it may be a scalar (`authors: Jane`)
  // or arbitrary YAML, while getAuthors requires string[]. Normalize before the
  // query so a scalar renders correctly and malformed values don't crash render.
  const normalizedAuthors = normalizeAuthors(metadata?.authors);
  const authors = normalizedAuthors.length
    ? await api.site.getAuthors.query({
        siteId: site.id,
        authors: normalizedAuthors,
      })
    : undefined;

  // GitHub cannot edit a Word document or a PDF in the browser: no edit link.
  const showEditLink =
    !isConvertiblePath(blob.path) &&
    !isFilePage &&
    !isPrPreview(site) &&
    (metadata?.showEditLink ?? siteConfig?.showEditLink);
  const pageReadingTime =
    !isFilePage &&
    (metadata?.showReadingTime ?? siteConfig?.showReadingTime) === true
      ? readingTime(pageContent ?? '')
      : undefined;
  const lastUpdated = isFilePage
    ? undefined
    : resolveLastUpdated({
        metadata: metadata as Record<string, unknown> | null,
        siteConfig,
        contentUpdatedAt: blob.contentUpdatedAt,
      });
  // A file page has its own Download link instead
  const showRawLink = !isFilePage && siteConfig?.showRawLink;
  const normalizedRootDir = site?.rootDir
    ? `${site.rootDir.replace(/^(.?\/)+|\/+$/g, '')}/`
    : '';
  // A listing index is not a page to discuss: the site-wide comments setting
  // skips page-level listings (frontmatter showComments: true still shows them)
  const showPageComments =
    !isPrPreview(site) &&
    (metadata?.showComments ??
      (pageLevelRoute ? false : siteConfig?.showComments));
  const showBacklinks = siteConfig?.showBacklinks ?? true;
  const giscusConfig = siteConfig?.giscus;
  const activeSidebarPath = (() => {
    const paths = siteConfig?.sidebar?.paths;
    if (!paths || paths.length === 0) return undefined;
    const pagePath = '/' + blob.path;
    return paths.find(
      (path) =>
        pagePath === path ||
        pagePath.startsWith(path.endsWith('/') ? path : path + '/'),
    );
  })();
  const sidebarEnabled = (() => {
    const enabled = metadata?.showSidebar ?? siteConfig?.showSidebar;
    if (!enabled) return false;
    const paths = siteConfig?.sidebar?.paths;
    if (!paths || paths.length === 0) return true;
    return activeSidebarPath !== undefined;
  })();
  // A changelog timeline TOC would list every entry's subheadings, so it's off there
  const isChangelogTimeline =
    changelog?.kind === 'index' || changelog?.kind === 'file';
  // A page-level listing's item headings never enter the ToC, so without
  // headings of its own the column would be empty (and narrow the grid)
  // Same for a post without headings: no empty rail pushing the column left
  const emptyListingToc =
    (pageLevelRoute != null || isPost) && !hasTocHeadings(pageContent ?? '');
  const showToc =
    !isFilePage &&
    !isChangelogTimeline &&
    !emptyListingToc &&
    (metadata?.showToc ?? siteConfig?.showToc);
  // Where the sidebar, contents and graph go (docs/plans/2026-11-09-site-layouts-design.md).
  // Decided on the server: a rail with too few headings would be empty, so
  // there's no rail column at all then (nothing jumps once headings are read)
  const layout = pageLayout(metadata?.layout, siteConfig?.layout);
  const resolved = resolveLayout({
    layout,
    sidebarEnabled,
    pageShowsSidebar: metadata?.showSidebar,
    showToc: !!showToc,
    tocStyle: resolveTocStyle(metadata?.toc, siteConfig?.toc),
    pageTocStyle: styleOf(metadata?.toc),
    tocHeadings: countTocHeadings(pageContent ?? ''),
    showGraph:
      metadata?.showKnowledgeGraph ?? siteConfig?.showKnowledgeGraph ?? false,
    pageShowsGraph: metadata?.showKnowledgeGraph,
  });
  // The page has site contents: a sidebar column, or the page menu's drawer
  const showSidebar = resolved.sidebar !== 'none';
  const sidebarColumn = resolved.sidebar === 'column';
  // The right column holds only the panel, the right rail and the graph
  const showRightColumn =
    resolved.showGraph ||
    resolved.toc === 'panel' ||
    resolved.toc === 'rail-right';
  // Reading without a sidebar column: menu button and left rail, text centred
  const readingGrid = layout === 'reading' && !sidebarColumn;
  // Previous and next pages stand in for the sidebar on plain pages
  // (posts, changelogs and listings have their own navigation)
  const showPageNav =
    resolved.pageNav && !changelog && !isPost && !pageLevelRoute;
  const heroConfig = resolveHeroConfig(
    metadata && {
      ...metadata,
      title: pageTitle ?? '',
      description: displayDescription(metadata),
    },
    siteConfig,
  );
  // A file page always has the plain page header (its title over the file)
  const showHero = heroConfig.showHero && !changelog && !isFilePage;
  // Shown under the hero (default-theme.css). Without a hero, an opening h1
  // stays hidden: the page header takes its place.
  const ownHeading =
    (showHero && hasOwnHeading(pageContent ?? '', heroConfig.title)) ||
    undefined;

  const showBreadcrumbs =
    (metadata?.showBreadcrumbs ?? siteConfig?.showBreadcrumbs) !== false;
  const hasSection =
    typeof metadata?.section === 'string' && metadata.section.trim() !== '';

  let siteTree: Node[] | undefined;

  // TODO this should be part off the project layout so that it's not computed for each page
  // Breadcrumbs reuse the sidebar's tree so both trails match. Off the
  // sidebar's paths, they use the whole (still contentHide-filtered) tree.
  if (showSidebar || (showBreadcrumbs && !hasSection)) {
    siteTree = await api.site.getSiteTree
      .query({
        siteId: site.id,
        orderBy: siteConfig?.sidebar?.orderBy,
        paths: !showSidebar
          ? undefined
          : activeSidebarPath
            ? [activeSidebarPath]
            : siteConfig?.sidebar?.paths,
        contentHide: siteConfig?.contentHide,
      })
      .catch(() => []);
  }

  // Drafts stay out of the sidebar; breadcrumbs use the full tree
  const sidebarItems = showSidebar ? withoutDrafts(siteTree ?? []) : [];

  const breadcrumbs = showBreadcrumbs
    ? pageHeaderBreadcrumbs({
        tree: siteTree ?? [],
        pagePath: blob.path,
        title: pageTitle,
        section: metadata?.section,
      })
    : undefined;
  const postHero = isPost
    ? resolvePostHero({
        metadata: {
          ...(metadata as Record<string, unknown> | null),
          showHero: heroConfig.showHero,
        },
        body: pageContent ?? '',
        pagePath: blob.path,
        files: siteFilePaths,
        siteHostname,
        permalinks: permalinksMapping,
        dimensions: imageDimensions,
      })
    : null;

  // Copy as Markdown / open in ChatGPT or Claude, beside the title of
  // Markdown pages (config showPageActions). The raw source is served at the
  // page's file path on the site's own host.
  const markdownPath = `/${blob.path.split('/').map(encodeURIComponent).join('/')}`;
  const pageActions =
    siteConfig?.showPageActions === true && /\.mdx?$/i.test(blob.path) ? (
      <PageActions
        markdownPath={markdownPath}
        markdownUrl={`${getSiteUrl(site)}${markdownPath}`}
        showAiLinks={!isRestricted(site.privacyMode)}
      />
    ) : undefined;

  const pageHeaderProps = {
    title: pageTitle ?? '',
    // A file page's description is the file's opening text: <head> only
    description: isFilePage ? '' : (displayDescription(metadata) ?? ''),
    date: metadata?.date,
    readingTime: pageReadingTime,
    breadcrumbs,
    showHero: heroConfig.showHero && !isFilePage,
    authors,
    tags: showTags
      ? frontmatterTags(metadata as Record<string, unknown> | null)
      : undefined,
  };

  return (
    <>
      {/* it should be in the head */}
      <style
        id="unocss-mdx"
        dangerouslySetInnerHTML={{
          __html: scopedCss.css,
        }}
      />
      <UrlNormalizer />
      {chromeMarker}
      {annotationsOverlay('page-main')}

      {showSidebar && <SidebarMobileNav items={sidebarItems} prefix={''} />}

      {showHero && (
        <Hero
          title={heroConfig.title}
          description={heroConfig.description}
          image={heroConfig.image}
          cta={heroConfig.cta}
          imageLayout={heroConfig.imageLayout}
          overlay={heroConfig.overlay}
        />
      )}

      <div
        className={clsx(
          'layout-inner',
          readingGrid
            ? ['layout-reading', showRightColumn && 'has-right-panel']
            : [
                sidebarColumn && showRightColumn && 'has-sidebar-and-toc',
                !sidebarColumn && showRightColumn && 'has-toc',
                sidebarColumn && !showRightColumn && 'has-sidebar',
                resolved.railColumn && 'is-toc-rail',
              ],
        )}
      >
        {sidebarColumn && (
          <div className="layout-inner-left">
            <SidebarDesktop items={sidebarItems} />
          </div>
        )}
        {/* Always present under reading: the centre is the grid's second column */}
        {readingGrid && (
          <div className="layout-inner-left">
            <div className="reading-rail">
              {resolved.sidebar === 'drawer' && (
                <SiteContentsMenu items={sidebarItems} />
              )}
              {resolved.toc === 'rail-left' && (
                <aside className="page-toc-container is-rail is-left">
                  <TocRail side="left" />
                </aside>
              )}
            </div>
          </div>
        )}

        <div
          className={clsx(
            'layout-inner-center',
            isPost && 'post-layout',
            pageLevelRoute && 'listing-layout',
          )}
          data-view={pageLevelRoute?.view}
        >
          <main className="page-main" id="page-main">
            {changelog?.kind === 'index' ? (
              <>
                <ChangelogIndexPage
                  site={site}
                  dir={changelog.dir}
                  page={changelogPage!}
                  title={pageTitle || 'Changelog'}
                  intro={
                    pageContent?.trim() ? (
                      // Keyed by page number so `?page=` navigation remounts
                      // the intro and re-runs its page scripts.
                      <div
                        id="mdxpage"
                        key={`${blob.path}?page=${changelogPage}`}
                      >
                        {compiledContent}
                      </div>
                    ) : undefined
                  }
                  renderMode={renderMode}
                  siteHostname={siteHostname}
                  siteFilePaths={siteFilePaths}
                  permalinksMapping={permalinksMapping}
                  imageDimensions={imageDimensions}
                  showTags={showTags}
                />
                {/* No intro (empty body), so compiledContent with its page
                    scripts isn't rendered: load the scripts here instead.
                    Keyed by page number so `?page=` navigation re-runs them. */}
                {!pageContent?.trim() && pageScripts.length > 0 && (
                  <PageScripts
                    key={`${blob.path}?page=${changelogPage}`}
                    srcs={pageScripts}
                  />
                )}
                <CanvasEnhancer />
              </>
            ) : changelog?.kind === 'file' ? (
              // Not a page-level .rendered-mdx: prose styles would number and
              // indent the entry list. The plugin marks intro and bodies itself.
              <>
                <div id="mdxpage">{compiledContent}</div>
                <CanvasEnhancer />
              </>
            ) : changelog?.kind === 'entry' ? (
              <ChangelogEntryPage
                siteId={site.id}
                dir={changelog.dir}
                blobPath={blob.path}
                authors={authors}
              >
                <div id="mdxpage">{compiledContent}</div>
                <CanvasEnhancer />
              </ChangelogEntryPage>
            ) : isPost ? (
              <PostLayout
                title={pageTitle ?? ''}
                description={displayDescription(metadata) ?? ''}
                eyebrow={linkCollectionCrumb(
                  breadcrumbs?.slice(0, -1) ?? [],
                  postRoute.kind === 'post' ? postRoute.collection : null,
                  { section: metadata?.section, tree: siteTree },
                )}
                authors={authors}
                date={metadata?.date}
                locale={locale}
                readingTime={pageReadingTime}
                updated={lastUpdated}
                hero={postHero}
                tags={showTags ? postTags : undefined}
                showHeader={!heroConfig.showHero}
                after={
                  postRoute.kind === 'post' &&
                  postRoute.collection && (
                    <Suspense fallback={null}>
                      <PostFooterSection
                        siteId={site.id}
                        rootDir={site.rootDir ?? undefined}
                        collection={postRoute.collection}
                        pagePath={blob.path}
                        siteHostname={siteHostname}
                        files={siteFilePaths}
                        permalinks={permalinksMapping}
                        locale={locale}
                      />
                    </Suspense>
                  )
                }
              >
                {showToc && <TocInline tocStyle={resolved.inlineTocStyle} />}
                <div
                  className="rendered-mdx"
                  id="mdxpage"
                  data-own-heading={ownHeading}
                >
                  {compiledContent}
                </div>
                <CanvasEnhancer />
              </PostLayout>
            ) : pageLevelRoute ? (
              <ListingPage
                {...pageHeaderProps}
                view={pageLevelRoute.view}
                feedUrl={listingFeedUrl(pageLevelRoute, siteConfig?.enableRss)}
                intro={compiledContent}
                hasIntro={hasIntroText(pageContent ?? '')}
                listing={pageListing}
                ownHeading={ownHeading}
              >
                <CanvasEnhancer />
              </ListingPage>
            ) : (
              <BlogLayout
                {...pageHeaderProps}
                updated={lastUpdated}
                actions={pageActions}
              >
                {filePage ? (
                  filePage.extension === 'pdf' ? (
                    <PdfFilePage
                      title={pageTitle ?? ''}
                      size={blob.size}
                      src={filePage.src}
                    />
                  ) : filePage.extension === 'csv' ||
                    filePage.extension === 'tsv' ? (
                    <CsvFilePage
                      title={pageTitle ?? ''}
                      size={blob.size}
                      src={filePage.src}
                      delimiter={filePage.extension === 'tsv' ? '\t' : ','}
                    />
                  ) : null
                ) : (
                  <>
                    {showToc && (
                      <TocInline tocStyle={resolved.inlineTocStyle} />
                    )}
                    <div
                      className="rendered-mdx"
                      id="mdxpage"
                      data-own-heading={ownHeading}
                    >
                      {compiledContent}
                    </div>
                    <CanvasEnhancer />
                  </>
                )}
              </BlogLayout>
            )}
          </main>

          {showPageNav && (
            <PostNav
              {...adjacentPages(sidebarItems, blob.path)}
              label="Previous and next pages"
            />
          )}

          {(showEditLink || showRawLink) && (
            <div className="page-edit-button-container">
              {showEditLink && (
                <Link
                  href={`https://github.com/${site?.ghRepository}/edit/${site?.ghBranch}/${normalizedRootDir}${blob.path}`}
                  className="page-edit-button"
                  target="_blank"
                >
                  Edit this page <EditIcon width={16} />
                </Link>
              )}
              {showRawLink && (
                <Link
                  href={`/api/raw/${encodeURIComponent(userName)}/${encodeURIComponent(projectName)}/${blob.path}`}
                  className="page-edit-button"
                  target="_blank"
                >
                  {isConvertiblePath(blob.path)
                    ? 'Download original'
                    : 'View raw markdown'}{' '}
                  <CodeIcon width={16} />
                </Link>
              )}
            </div>
          )}

          {showBacklinks && (
            <BacklinksPanel siteId={site.id} blobId={blob.id} />
          )}

          {resolved.showGraph && (
            <GraphInline siteId={site.id} currentBlobId={blob.id} />
          )}

          {/* giscus is a public GitHub Discussions thread: never on a members-only site. */}
          {showPageComments && !isMembersOnly(site.privacyMode) && (
            <div className="page-comments-container">
              <Comments
                {...giscusConfig}
                repo={
                  giscusConfig?.repo ??
                  (site.ghRepository as GiscusProps['repo'])
                }
                repoId={giscusConfig?.repoId ?? undefined}
                categoryId={giscusConfig?.categoryId ?? undefined}
              />
            </div>
          )}
        </div>

        {showRightColumn && (
          <div className="layout-inner-right">
            {resolved.showGraph && (
              <GraphSidePanel siteId={site.id} currentBlobId={blob.id} />
            )}
            {resolved.toc === 'rail-right' && (
              <aside className="page-toc-container is-rail">
                <TocRail />
              </aside>
            )}
            {resolved.toc === 'panel' && (
              <aside className="page-toc-container">
                <TableOfContents />
              </aside>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function isPastLastPage(p?: { page: number; pageCount: number }): boolean {
  return p !== undefined && p.page > p.pageCount;
}

function redirectIfConfigured(
  siteConfig: SiteConfig | null,
  slug: string,
): void {
  const match = resolveConfigRedirect(siteConfig?.redirects, slug);
  if (!match) return;
  if (match.permanent) permanentRedirect(match.url);
  redirect(match.url);
}
