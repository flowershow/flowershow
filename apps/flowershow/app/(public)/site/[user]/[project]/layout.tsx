import { isRestricted } from '@/lib/privacy-mode';
import { GoogleAnalytics } from '@next/third-parties/google';
import clsx from 'clsx';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import Script from 'next/script';
import { cache, type ReactNode } from 'react';
import { AnonSiteNotice } from '@/components/public/anon-site-notice';
import { isPrPreview } from '@/lib/pr-previews/is-preview';
import BuiltWithFloatingButton from '@/components/public/built-with-floating-button';
import { CustomHead } from '@/components/public/custom-head';
import Footer from '@/components/public/footer';
import { FlowershowAnalytics } from '@/components/public/flowershow-analytics';
import { ChromeErrorBoundary } from '@/components/public/chrome-error-boundary';
import Nav, { CustomNavbar } from '@/components/public/nav';
import { SiteBanner } from '@/components/public/site-banner';
import { SiteProvider } from '@/components/public/site-context';
import { TemporarySiteBanner } from '@/components/public/temporary-site-banner';
import { env } from '@/env.mjs';
import { isAnonymousSite, reportAbuseUrl } from '@/lib/anon-site-safety';
import { getConfig } from '@/lib/app-config';
import { customCssHref } from '@/lib/custom-css';
import { formatBannerText } from '@/lib/format-banner-text';
import {
  Feature,
  isFeatureEnabled,
  isSocialCardsEnabled,
} from '@/lib/feature-flags';
import {
  customDomainRedirect,
  markCustomDomainLive,
} from '@/lib/custom-domain-redirect';
import { getSiteUrl } from '@/lib/get-site-url';
import {
  buildSocialMetadata,
  socialCardUrl,
  socialCardVersion,
  toCardInputs,
} from '@/lib/social-preview';
import type { SiteConfig } from '@/components/types';
import { loadProtectedCardSource } from '@/lib/protected-card-source';
import { getThemeUrl } from '@/lib/get-theme';
import { resolveNavBrand, resolveSiteName } from '@/lib/site-config';
import { loadCustomFooter, loadCustomNavbar } from '@/lib/site-chrome';
import { fontBody, fontBrand, fontHeading } from '@/styles/fonts-public';
import { TRPCReactProvider } from '@/trpc/react';
import { api } from '@/trpc/server';
import Providers from './_components/providers';
import '@/styles/prism.css';
import '@/styles/callouts.css';
import '@/styles/default-theme.css';
import { THEME_PREFERENCE_STORAGE_KEY } from '@/lib/const';
import type { SiteLookupResult } from '@/server/api/types';
import KatexStylesLoader from './_components/katex-loader';
import SiteLogoutButton from './_components/site-logout-button';

const { title: configTitle, description, favicon, thumbnail } = getConfig();
const title = configTitle ?? 'Flowershow';

/**
 * Site lookup shared by generateMetadata and the layout body: React cache()
 * dedupes it within a request, so the page costs one lookup, not two.
 */
const lookupSite = cache(
  async (
    username: string,
    projectName: string,
  ): Promise<SiteLookupResult | null> => {
    if (username === '_domain') {
      return api.site.getByDomain.query({ domain: projectName });
    }
    if (username === 'anon') {
      return api.site.getAnonymous.query({ projectName });
    }
    return api.site.get.query({ username, projectName });
  },
);

/** Pre-social-cards metadata, used when the flag is off (no lookups). */
const staticMetadata: Metadata = {
  title,
  description,
  icons: [favicon],
  openGraph: {
    title,
    description,
    type: 'website',
    url: `https://${env.NEXT_PUBLIC_ROOT_DOMAIN}`,
    images: [{ url: thumbnail, width: 1200, height: 630, alt: 'Thumbnail' }],
  },
  twitter: {
    card: 'summary_large_image',
    title,
    description,
    images: [{ url: thumbnail, width: 1200, height: 630, alt: 'Thumbnail' }],
  },
};

export async function generateMetadata(props: {
  params: Promise<RouteParams>;
}): Promise<Metadata> {
  if (!isSocialCardsEnabled()) return staticMetadata;
  const params = await props.params;
  const base: Metadata = { title, description, icons: [favicon] };
  const fallbackImage = { url: thumbnail, width: 1200, height: 630 };

  const site = await lookupSite(
    decodeURIComponent(params.user),
    decodeURIComponent(params.project),
  ).catch(() => null);
  if (!site) {
    return {
      ...base,
      ...buildSocialMetadata({
        title,
        description,
        url: `https://${env.NEXT_PUBLIC_ROOT_DOMAIN}`,
        image: fallbackImage,
      }),
    };
  }

  const siteUrl = getSiteUrl(site);
  // Same inputs as the /_og route: protected sites use DB config only
  // (tRPC getConfig would throw without the visitor cookie).
  let cardSite = site;
  let siteConfig: SiteConfig | null;
  if (isRestricted(site.privacyMode)) {
    const { plan, dbConfig } = await loadProtectedCardSource(site.id);
    cardSite = { ...site, plan: plan ?? undefined };
    siteConfig = dbConfig;
  } else {
    siteConfig = await api.site.getConfig
      .query({ siteId: site.id })
      .catch(() => null);
  }
  const inputs = toCardInputs({
    site: cardSite,
    siteConfig,
    blob: null,
    slug: '/',
  });
  const image = {
    url: socialCardUrl(siteUrl, '/', socialCardVersion(inputs)),
    width: 1200,
    height: 630,
  };
  return {
    ...base,
    ...buildSocialMetadata({ title, description, url: `${siteUrl}/`, image }),
  };
}

interface RouteParams {
  user: string;
  project: string;
}

export default async function PublicLayout(props: {
  params: Promise<RouteParams>;
  children: ReactNode;
}) {
  const params = await props.params;

  const { children } = props;

  const username = decodeURIComponent(params.user); // user's github username or "_domain" if on custom domain (see middleware)
  const projectName = decodeURIComponent(params.project);

  const site = await lookupSite(username, projectName);

  if (!site) {
    notFound();
  }

  const customDomainUrl = customDomainRedirect(username, site);
  if (customDomainUrl) {
    return redirect(customDomainUrl);
  }
  if (username === '_domain') {
    // This request came in through the custom domain, so its DNS works.
    await markCustomDomainLive(site).catch((error) =>
      console.error('[custom-domain] Failed to mark domain live', error),
    );
  }

  const sitePrefix = '';
  const appConfig = getConfig();

  const siteConfigPromise = api.site.getConfig
    .query({
      siteId: site.id,
    })
    .catch(() => null);

  const [siteConfig, customStylesheet, customFooter, customNavbar] =
    await Promise.all([
      siteConfigPromise,
      // custom.css is linked as a cached same-origin stylesheet, not inlined.
      // If its metadata can't be loaded, still link it (unversioned, served
      // must-revalidate) rather than drop the site's styling.
      api.site.getCustomStylesheet
        .query({
          siteId: site.id,
        })
        .catch(() => ({ version: null, usesGoogleFonts: false })),
      // Premium: `_footer.html` replaces the default footer body (null otherwise).
      loadCustomFooter({ site }),
      // Premium: `_navbar.html` replaces the navbar content (null otherwise).
      loadCustomNavbar({ site }),
    ]);

  const usesGoogleFonts = customStylesheet?.usesGoogleFonts ?? false;

  // Theme from official Flowershow Themes collection
  const themeName =
    typeof siteConfig?.theme === 'string' // backward compatibility for theme of type string
      ? siteConfig.theme
      : siteConfig?.theme?.theme;
  const themeUrl = themeName ? getThemeUrl(themeName) : null;
  // Light/Dark
  let showThemeModeSwitch = false;
  let defaultMode = 'light';

  if (typeof siteConfig?.theme !== 'string') {
    showThemeModeSwitch = siteConfig?.theme?.showModeSwitch ?? false;

    if (
      siteConfig?.theme?.defaultMode &&
      ['light', 'dark', 'system'].includes(siteConfig?.theme?.defaultMode)
    ) {
      defaultMode = siteConfig?.theme?.defaultMode;
    }
  }

  const siteName = resolveSiteName(siteConfig, site.projectName);
  const { logo, title: navTitle } = resolveNavBrand(
    siteConfig,
    siteName,
    appConfig.logo,
  );
  const links = siteConfig?.nav?.links;
  const social = siteConfig?.social || siteConfig?.nav?.social;
  const canHideBuiltWith = isFeatureEnabled(Feature.NoBranding, site);
  const showBuiltWithButton =
    !canHideBuiltWith || !!siteConfig?.showBuiltWithButton;
  const showSearch =
    isFeatureEnabled(Feature.Search, site) && !!siteConfig?.enableSearch;
  const cta = siteConfig?.nav?.cta;
  // Anonymous (unclaimed) sites: visible notice + report-abuse links (flowershow-ctv).
  const isAnon = isAnonymousSite({ userId: site.user.id });
  const siteUrl = getSiteUrl(site);
  const showDefaultNav =
    !!siteConfig?.nav || !!siteConfig?.enableSearch || !!siteConfig?.social;
  // A custom navbar shows even when the site configures no default navbar.
  const showNav = !!customNavbar || showDefaultNav;

  const navElement = (
    <Nav
      logo={logo}
      url={sitePrefix || '/'}
      title={navTitle}
      links={links}
      social={social}
      showSearch={showSearch}
      searchId={site.id}
      showThemeSwitch={showThemeModeSwitch}
      cta={cta}
    />
  );
  const defaultNav = showDefaultNav ? navElement : null;

  return (
    <html
      className={clsx(
        fontBody.variable,
        fontHeading.variable,
        fontBrand.variable,
      )}
      lang="en"
      suppressHydrationWarning
      data-theme={defaultMode}
    >
      <head>
        {usesGoogleFonts && (
          <>
            <link rel="preconnect" href="https://fonts.googleapis.com" />
            <link
              rel="preconnect"
              href="https://fonts.gstatic.com"
              crossOrigin="anonymous"
            ></link>
          </>
        )}
        {themeUrl && <link rel="stylesheet" href={themeUrl} />}
        {/* Plain (non-precedence) link so it keeps its place after the theme. */}
        {customStylesheet && (
          <link
            rel="stylesheet"
            href={customCssHref(customStylesheet.version)}
          />
        )}
        {showThemeModeSwitch && (
          <script
            dangerouslySetInnerHTML={{
              __html: `
(function () {
  // Adjust data-theme attribute based on stored theme preference
  try {
    var t = localStorage.getItem('${THEME_PREFERENCE_STORAGE_KEY}');
    if (t) {
      if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      var el = document.documentElement;
      el.classList.add('disable-theme-transitions');
      if (el.getAttribute('data-theme') !== t) el.setAttribute('data-theme', t);
      setTimeout(function(){ el.classList.remove('disable-theme-transitions'); }, 0);
    } 
  } catch(_) {}
})();`,
            }}
          />
        )}
        <noscript>
          <link
            rel="stylesheet"
            href="https://cdn.jsdelivr.net/npm/katex@0.16.8/dist/katex.min.css"
            integrity="sha384-GvrOXuhMATgEsSwCs4smul74iXGOixntILdUW9XmUC6+HX0sLNAK3q71HotJqlAn"
            crossOrigin="anonymous"
          />
        </noscript>
        {!isPrPreview(site) && siteConfig?.umami && (
          <Script
            defer
            src={siteConfig.umami.src ?? 'https://cloud.umami.is/script.js'}
            data-website-id={siteConfig.umami.websiteId}
          />
        )}
        <FlowershowAnalytics site={site} />
        {/* User-configured custom head HTML — Premium-only, rendered on the public site only. */}
        {isFeatureEnabled(Feature.CustomHead, site) && siteConfig?.head && (
          <CustomHead html={siteConfig.head} />
        )}
      </head>
      <body>
        {!isPrPreview(site) && siteConfig?.analytics && (
          <GoogleAnalytics gaId={siteConfig.analytics} />
        )}
        <TRPCReactProvider>
          <Providers>
            <SiteProvider
              value={{
                user: params.user,
                project: params.project,
                prefix: sitePrefix,
                unoptimizedImages: isRestricted(site.privacyMode),
                contentHide: siteConfig?.contentHide?.map((p) =>
                  p.startsWith('/') ? p : `/${p}`,
                ),
              }}
            >
              {/* TODO hacky, temp; move data-plan to root level layout (create separate one for user sites)
          and don't decide based on that button */}
              <div
                data-plan={!showBuiltWithButton && 'premium'}
                className={clsx('site-layout', !showNav && 'no-nav')}
              >
                {isAnon && <AnonSiteNotice siteUrl={siteUrl} />}
                {site.isTemporary && site.anonymousOwnerId && (
                  <TemporarySiteBanner
                    siteId={site.id}
                    expiresAt={site.expiresAt ?? null}
                    anonymousOwnerId={site.anonymousOwnerId}
                  />
                )}
                {siteConfig?.banner?.text && (
                  <SiteBanner
                    siteId={site.id}
                    text={siteConfig.banner.text}
                    dismissible={siteConfig.banner.dismissible !== false}
                  >
                    {formatBannerText(siteConfig.banner.text)}
                  </SiteBanner>
                )}
                {customNavbar ? (
                  // If the custom navbar fails to render, fall back to the default
                  // navbar, even on a site that configures none: the layout
                  // has no `.no-nav` here, so a navbar must be shown.
                  <ChromeErrorBoundary label="navbar" fallback={navElement}>
                    <CustomNavbar
                      content={customNavbar}
                      showSearch={showSearch}
                      searchId={site.id}
                      showThemeSwitch={showThemeModeSwitch}
                    />
                  </ChromeErrorBoundary>
                ) : (
                  defaultNav
                )}
                <div className="site-body">{children}</div>
                <Footer
                  siteName={siteName}
                  social={social}
                  navigation={siteConfig?.footer?.navigation}
                  customContent={customFooter}
                  reportAbuseUrl={
                    isAnon ? reportAbuseUrl(`${siteUrl}/`) : undefined
                  }
                />
                {showBuiltWithButton && <BuiltWithFloatingButton />}
                {isRestricted(site.privacyMode) && (
                  <SiteLogoutButton
                    siteId={site.id}
                    sitename={site.projectName}
                  />
                )}
              </div>
            </SiteProvider>
          </Providers>
        </TRPCReactProvider>
        <KatexStylesLoader />
      </body>
    </html>
  );
}
