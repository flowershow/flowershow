import {
  canAdminSite,
  canPublishToSite,
  type SiteAccess,
  siteAuthzSelect,
  siteRole,
} from '@/lib/site-authz';
import { notFound, redirect } from 'next/navigation';
import type { ReactNode } from 'react';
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

  const allowed = need === 'admin' ? canAdminSite : canPublishToSite;
  if (!site || !allowed(session.user.id, site)) {
    notFound();
  }
  // Allowed above, so the role grants at least publish.
  const access = siteRole(session.user.id, site) as SiteAccess;

  const openAnnotations = await prisma.annotation.count({
    where: { siteId: site.id, status: 'open' },
  });

  return (
    <>
      <SiteSettingsHeader site={site} />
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
