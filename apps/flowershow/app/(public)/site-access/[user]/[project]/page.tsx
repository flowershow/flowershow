import clsx from 'clsx';
import { jwtVerify } from 'jose';
import { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getConfig } from '@/lib/app-config';
import { markCustomDomainLive } from '@/lib/custom-domain-redirect';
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
import { isRestricted } from '@/lib/privacy-mode';
import { safeReturnPath } from '@/lib/safe-return-path';
import { roleAllows } from '@/lib/site-authz';
import { resolveSiteName } from '@/lib/site-config';
import { siteKeyBytes } from '@/lib/site-hmac-key';
import { SITE_PATHS } from '@/lib/site-owner-session';
import { getSiteViewer } from '@/lib/site-viewer';
import prisma from '@/server/db';
import {
  fontBrand,
  fontDashboardBody,
  fontDashboardHeading,
} from '@/styles/fonts-dashboard';
import { api } from '@/trpc/server';
import { SignedInAs } from './_components/signed-in-as';
import { SiteLoginForm } from './_components/site-login-form';
import { SiteSignInButton } from './_components/site-signin-button';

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

/** True when the request carries a valid visitor-password cookie for this site. */
async function hasValidVisitorCookie(siteId: string): Promise<boolean> {
  const cookie = (await cookies()).get(SITE_ACCESS_COOKIE_NAME(siteId));
  if (!cookie?.value) return false;
  try {
    const _site = await internalGetSiteById(siteId);
    if (!_site) return false;
    const secret = await siteKeyBytes(_site.id, _site.tokenVersion);
    await jwtVerify(cookie.value, secret, { audience: siteId });
    return true;
  } catch {
    return false;
  }
}

export default async function LoginPage(props: {
  params: Promise<RouteParams>;
  searchParams: Promise<{ returnTo?: string }>;
}) {
  const params = await props.params;
  const userName = decodeURIComponent(params.user); // user's github username or "_domain" if on custom domain (see middleware)
  const projectName = decodeURIComponent(params.project);
  const returnPath = safeReturnPath((await props.searchParams).returnTo);

  const site = await getSite(userName, projectName);

  if (userName === '_domain') {
    // This request came in through the custom domain, so its DNS works. A
    // restricted site's layout (which also does this) only renders after the
    // gate, so a custom domain nobody can pass yet would never go live.
    await markCustomDomainLive(site).catch((error) =>
      console.error('[custom-domain] Failed to mark domain live', error),
    );
  }

  // Every redirect() stays outside any try: it throws NEXT_REDIRECT.
  if (!isRestricted(site.privacyMode)) redirect(returnPath);

  const viewer = await getSiteViewer(site.id, await headers());
  if (roleAllows(viewer?.role, 'read')) redirect(returnPath);

  if (await hasValidVisitorCookie(site.id)) redirect(returnPath);

  // Signed in to this site, but that account cannot read it.
  const viewerEmail = viewer
    ? ((
        await prisma.user.findUnique({
          where: { id: viewer.userId },
          select: { email: true },
        })
      )?.email ?? null)
    : null;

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

      {viewer ? (
        <SignedInAs
          email={viewerEmail}
          siteId={site.id}
          returnPath={returnPath}
        />
      ) : (
        <SiteSignInButton
          href={`${SITE_PATHS.signin}?return=${encodeURIComponent(returnPath)}`}
        />
      )}
    </div>
  );
}
