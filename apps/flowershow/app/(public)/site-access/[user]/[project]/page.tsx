import clsx from 'clsx';
import { jwtVerify } from 'jose';
import { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { getConfig } from '@/lib/app-config';
import { isSocialCardsEnabled } from '@/lib/feature-flags';
import {
  buildSocialMetadata,
  socialCardUrl,
  socialCardVersion,
  toCardInputs,
} from '@/lib/social-preview';
import { loadProtectedCardSource } from '@/lib/protected-card-source';
import { SITE_ACCESS_COOKIE_NAME } from '@/lib/const';
import { internalGetSiteById } from '@/lib/db/internal';
import { getSite } from '@/lib/get-site';
import { getSiteUrl } from '@/lib/get-site-url';
import { isEmoji } from '@/lib/is-emoji';
import { resolveSiteName } from '@/lib/site-config';
import { resolveContentLink } from '@/lib/resolve-link';
import { siteKeyBytes } from '@/lib/site-hmac-key';
import {
  fontBrand,
  fontDashboardBody,
  fontDashboardHeading,
} from '@/styles/fonts-dashboard';
import { api } from '@/trpc/server';
import { SiteLoginForm } from './_components/site-login-form';

const config = getConfig();

interface RouteParams {
  user: string;
  project: string;
}

export async function generateMetadata(props: {
  params: Promise<RouteParams>;
}): Promise<Metadata> {
  const robots = { index: false, follow: false };
  // Cards off: just the title, no lookups.
  if (!isSocialCardsEnabled()) return { title: 'Sign in', robots };
  const params = await props.params;
  const site = await getSite(
    decodeURIComponent(params.user),
    decodeURIComponent(params.project),
  );
  // Mirrors the /_og route's protected path: DB config + plan, no blob.
  const { plan, dbConfig } = await loadProtectedCardSource(site.id);
  const inputs = toCardInputs({
    site: { ...site, plan },
    siteConfig: dbConfig,
    blob: null,
    slug: '/',
  });
  const siteUrl = getSiteUrl(site);
  const image = {
    url: socialCardUrl(siteUrl, '/', socialCardVersion(inputs)),
    width: 1200,
    height: 630,
  };
  // Name only: nothing from the site's config description on a sign-in page.
  return {
    title: 'Sign in',
    robots,
    ...buildSocialMetadata({
      title: inputs.siteName,
      url: `${siteUrl}/`,
      image,
    }),
  };
}

export default async function LoginPage(props: {
  params: Promise<RouteParams>;
}) {
  const params = await props.params;
  const userName = decodeURIComponent(params.user); // user's github username or "_domain" if on custom domain (see middleware)
  const projectName = decodeURIComponent(params.project);

  const site = await getSite(userName, projectName);

  if (site.privacyMode === 'PUBLIC') {
    // TODO redirect to returnTo
    redirect(getSiteUrl(site));
  }

  const cookie = (await cookies()).get(SITE_ACCESS_COOKIE_NAME(site.id));

  if (cookie?.value) {
    try {
      const _site = await internalGetSiteById(site.id); // TODO should be a better way
      if (!_site) {
        notFound();
      }
      const secret = await siteKeyBytes(_site.id, _site.tokenVersion);

      await jwtVerify(cookie.value, secret, { audience: site.id });
      // TODO redirect to returnTo
      redirect(getSiteUrl(site));
    } catch (_) {
      console.log('Not authenticated');
      // display the form
    }
  }

  const siteBranding = await api.site.getSiteBranding
    .query({
      siteId: site.id,
    })
    .catch(() => null);
  const logo = siteBranding?.logo ?? config.logo;
  // Same resolution as the metadata (DB config only): siteName ?? title ?? projectName.
  const { dbConfig } = await loadProtectedCardSource(site.id);
  const siteName = String(resolveSiteName(dbConfig, site.projectName));

  return (
    <div
      className={clsx(
        'mx-5 border border-primary-faint p-10 text-center sm:mx-auto sm:w-full sm:max-w-md sm:rounded-lg sm:shadow-md md:max-w-lg md:p-12',
        fontDashboardBody.variable,
        fontDashboardHeading.variable,
        fontBrand.variable,
      )}
    >
      {logo && isEmoji(logo) && (
        <span className="text-6xl" aria-label="Logo" role="img">
          {logo}
        </span>
      )}
      <h1 className="mt-6 text-center font-dashboard-heading text-3xl">
        {siteName}
      </h1>
      <p className="mt-2 text-sm text-stone-600">Authentication required</p>

      <div className="mt-8">
        <SiteLoginForm siteId={site.id} />
      </div>
    </div>
  );
}
