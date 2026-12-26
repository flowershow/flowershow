import { RssParamsSchema } from '@flowershow/api-contract';
import { Prisma } from '@prisma/client';
import type { NextRequest } from 'next/server';
import type { SiteConfig } from '@/components/types';
import {
  anonRobotsHeaders,
  isExpiredTemporarySite,
} from '@/lib/anonymous-site';
import { fetchFile } from '@/lib/content-store';
import { getSiteUrl } from '@/lib/get-site-url';
import { buildRssFeed } from '@/lib/rss';
import { hasSiteAccess } from '@/lib/site-access';
import { resolveSiteConfig, resolveSiteName } from '@/lib/site-config';
import { isSiteOwnHost, redirectToSiteOwnHost } from '@/lib/site-host';
import prisma from '@/server/db';

export async function GET(
  request: NextRequest,
  props: { params: Promise<{ user: string; project: string }> },
) {
  const parsedParams = RssParamsSchema.safeParse(await props.params);
  if (!parsedParams.success) {
    return new Response('Not found', { status: 404 });
  }

  const { user, project } = parsedParams.data;

  const site = await prisma.site.findFirst({
    where: {
      OR: [
        {
          user: {
            username: user,
          },
          projectName: project,
        },
        {
          customDomain: project,
        },
      ],
    },
    include: {
      user: true,
      blobs: {
        where: {
          OR: [
            { path: { endsWith: '.md' } },
            { path: { endsWith: '.mdx' } },
            { path: { endsWith: '.docx', mode: 'insensitive' } },
          ],
          metadata: {
            not: Prisma.AnyNull,
          },
        },
        select: {
          path: true,
          appPath: true,
          updatedAt: true,
          permalink: true,
          metadata: true,
        },
      },
    },
  });

  // Expired anonymous sites stop being served before the cleanup cron runs.
  if (!site || isExpiredTemporarySite(site)) {
    return new Response('Not found', { status: 404 });
  }

  // Serve the feed only on the site's own host(s). Middleware rewrites
  // /rss.xml here from the site's own host; other hosts are redirected.
  if (!isSiteOwnHost(request.headers.get('host'), site)) {
    return redirectToSiteOwnHost(site, '/rss.xml');
  }

  if (
    !(await hasSiteAccess(site, site.id, {
      session: null,
      headers: request.headers,
    }))
  ) {
    return new Response('Not found', { status: 404 });
  }

  const dbConfig = (site.configJson ?? null) as SiteConfig | null;

  let fileConfig: SiteConfig | null = null;
  try {
    const raw = await fetchFile({ projectId: site.id, path: 'config.json' });
    if (raw) fileConfig = JSON.parse(raw);
  } catch {
    // missing or invalid config.json — fall back to DB config only
  }

  const siteConfig = resolveSiteConfig(dbConfig, fileConfig, {
    siteId: site.id,
  });

  if (!siteConfig.enableRss) {
    return new Response('Not found', { status: 404 });
  }

  const siteUrl = getSiteUrl(site);
  const siteTitle = resolveSiteName(siteConfig, site.projectName);
  const siteDescription = siteConfig.description ?? `${siteTitle} RSS Feed`;

  const xml = buildRssFeed(
    { siteUrl, title: siteTitle, description: siteDescription },
    site.blobs.map((blob) => ({
      ...blob,
      metadata: blob.metadata as Record<string, unknown> | null,
    })),
    new Date(),
  );

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...anonRobotsHeaders(site),
    },
  });
}
