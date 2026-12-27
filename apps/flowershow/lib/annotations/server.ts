import type { AnnotationSettings } from '@flowershow/api-contract';
import { Prisma, type PrismaClient } from '@prisma/client';
import { siteCache } from '@/lib/site-cache';
import { readConfigFile } from '@/lib/site-config-file';
import type { NextRequest } from 'next/server';
import type { SiteConfig } from '@/components/types';
import { getSiteUrl } from '@/lib/get-site-url';
import { hasSiteAccess, siteAccessSelect } from '@/lib/site-access';
import { resolveSiteConfig } from '@/lib/site-config';
import prisma from '@/server/db';
import type { PageInfo } from './dto';
import { isAnnotationsEnabled } from './enabled';

export const annotationSiteSelect = Prisma.validator<Prisma.SiteSelect>()({
  ...siteAccessSelect,
  configJson: true,
  isTemporary: true,
  anonymousOwnerId: true,
  projectName: true,
  customDomain: true,
  subdomain: true,
  user: { select: { username: true } },
});

export type AnnotationSite = Prisma.SiteGetPayload<{
  select: typeof annotationSiteSelect;
}>;
type SiteForUrl = Pick<
  AnnotationSite,
  'projectName' | 'customDomain' | 'subdomain' | 'user'
>;

/**
 * Dashboard config merged with config.json (file wins), as the page renderer
 * sees it. Cached like the page's `site.getConfig`, so a visitor read or write
 * doesn't fetch config.json from R2 every time. Pass `fresh` right after
 * changing the config.
 */
export async function loadResolvedSiteConfig(
  site: { id: string; configJson: Prisma.JsonValue | null },
  opts: { fresh?: boolean } = {},
): Promise<SiteConfig> {
  const configJson = (site.configJson ?? null) as SiteConfig | null;
  const read = async () =>
    resolveSiteConfig(configJson, await readConfigFile(site.id));
  try {
    if (opts.fresh) return await read();
    return await siteCache(read, {
      siteId: site.id,
      name: 'annotations-site-config',
      deps: [configJson],
      tags: [`${site.id}-config`],
    });
  } catch (error) {
    // Storage is unreachable: the dashboard config alone, for this request.
    console.error('Could not read config.json', { siteId: site.id, error });
    return resolveSiteConfig(configJson, null);
  }
}

export function pageUrl(
  site: SiteForUrl,
  appPath: string | null,
): string | null {
  return appPath == null ? null : `${getSiteUrl(site)}${appPath}`;
}

/** Current sha and public URL of each path that still exists. */
export async function loadCurrentPages(
  db: Pick<PrismaClient, 'blob'>,
  site: SiteForUrl & { id: string },
  paths: string[],
): Promise<Map<string, PageInfo>> {
  if (paths.length === 0) return new Map();
  const blobs = await db.blob.findMany({
    where: { siteId: site.id, path: { in: [...new Set(paths)] } },
    select: { path: true, sha: true, appPath: true },
  });
  return new Map(
    blobs.map((blob) => [
      blob.path,
      { sha: blob.sha, url: pageUrl(site, blob.appPath) },
    ]),
  );
}

export async function annotationSettingsFor(
  db: Pick<PrismaClient, 'annotation'>,
  site: { id: string; configJson: Prisma.JsonValue | null },
  opts: { fresh?: boolean } = {},
): Promise<Omit<AnnotationSettings, 'privacyMode'>> {
  const [config, openAnnotations] = await Promise.all([
    loadResolvedSiteConfig(site, opts),
    db.annotation.count({ where: { siteId: site.id, status: 'open' } }),
  ]);
  return { annotationsEnabled: config.annotations === true, openAnnotations };
}

/** Coarse device class for analytics only; the User-Agent itself is never stored. */
export function deviceFromUserAgent(
  userAgent: string | null,
): 'mobile' | 'desktop' {
  return userAgent && /Mobi|Android|iPhone|iPad/i.test(userAgent)
    ? 'mobile'
    : 'desktop';
}

/**
 * The page as it is now when a visitor (no token) may read and add annotations
 * there: password gate passed, page exists, annotations on. Null otherwise.
 * Called on every visitor read and write.
 */
export async function openPage(
  site: AnnotationSite,
  path: string,
  request: NextRequest,
): Promise<PageInfo | null> {
  const canView = await hasSiteAccess(site, site.id, {
    session: null,
    headers: request.headers,
  });
  if (!canView) return null;
  const blob = await prisma.blob.findUnique({
    where: { siteId_path: { siteId: site.id, path } },
    select: { metadata: true, sha: true, appPath: true },
  });
  if (!blob) return null;
  const siteConfig = await loadResolvedSiteConfig(site);
  const enabled = isAnnotationsEnabled({
    site,
    siteConfig,
    pageMetadata: blob.metadata as Record<string, unknown> | null,
    pagePath: path,
  });
  return enabled ? { sha: blob.sha, url: pageUrl(site, blob.appPath) } : null;
}
