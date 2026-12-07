import { roleAllows, siteAuthzSelect, siteRole } from '@/lib/site-authz';
import { notFound, redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { lapsedReadersMessage } from '@/lib/settings-sections';
import { getUmamiClient } from '@/lib/site-analytics/umami-client';
import SiteTabs from '@/components/dashboard/site-tabs';
import { fullSiteSelect } from '@/server/api/types';
import { getSession } from '@/server/auth';
import prisma from '@/server/db';
import SiteSettingsHeader from './settings/header';

/**
 * Shared by the site tab layouts: role check, header, tabs. Settings,
 * Analytics and Members need admin; History and Annotations need publish.
 */
export default async function SiteTabsLayout({
  params,
  children,
  need,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
  need: 'publish' | 'admin';
}) {
  const { id } = await params;

  const session = await getSession();
  if (!session) {
    redirect('/login');
  }

  const site = await prisma.site.findUnique({
    where: { id: decodeURIComponent(id) },
    select: {
      ...fullSiteSelect,
      ...siteAuthzSelect(session.user.id),
    },
  });

  // `roleAllows` already refuses `lapsed`; the explicit check narrows the type.
  const access = siteRole(session.user.id, site);
  if (!site || !access || access === 'lapsed' || !roleAllows(access, need)) {
    notFound();
  }

  const openAnnotations = await prisma.annotation.count({
    where: { siteId: site.id, status: 'open' },
  });

  const lapsedMessage = lapsedReadersMessage(site, access);

  return (
    <>
      <SiteSettingsHeader site={site} />
      {lapsedMessage && (
        <p
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
        >
          {lapsedMessage}
        </p>
      )}
      <SiteTabs
        siteId={site.id}
        access={access}
        openAnnotations={openAnnotations}
        showAnalytics={getUmamiClient() !== null}
      />
      {children}
    </>
  );
}
