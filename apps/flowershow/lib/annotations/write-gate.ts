import type { NextRequest, NextResponse } from 'next/server';
import { siteAuthzSelect } from '@/lib/site-authz';
import prisma from '@/server/db';
import type { PageInfo } from './dto';
import { authorizeVisitorComment, errorResponse, isSiteManager } from './http';
import { annotationSiteSelect, loadCurrentPages, openPage } from './server';

/**
 * Gate for writes on one existing annotation (reply, resolve/reopen). The
 * annotation must belong to `siteId` (an id from another site is a 404), and
 * the caller must manage the site (owner or Premium editor; bearer token or
 * owner cookie) or be a visitor who may comment on the annotation's page right
 * now: on a members-only site that means a commenter or above, whose account
 * name comes back as `authorName`. Never trust the id alone.
 */
export async function authorizeAnnotationWrite(
  request: NextRequest,
  siteId: string,
  annotationId: string,
): Promise<
  | {
      annotation: { id: string; path: string };
      /** The page as it is now (undefined if it no longer exists). */
      page: PageInfo | undefined;
      /** The caller manages the site (owner or Premium editor). */
      isOwner: boolean;
      /** Members-only sites, non-manager callers: the account name to store. Undefined elsewhere. */
      authorName?: string;
    }
  | { response: NextResponse }
> {
  const notFound = () =>
    errorResponse(404, 'not_found', 'Annotations are not on for this page');
  const [site, annotation] = await Promise.all([
    prisma.site.findUnique({
      where: { id: siteId },
      select: annotationSiteSelect,
    }),
    prisma.annotation.findFirst({
      where: { id: annotationId, siteId },
      select: { id: true, path: true },
    }),
  ]);
  if (!site || !annotation) return { response: notFound() };

  const isOwner = await isSiteManager(request, siteId, (uid) =>
    prisma.site.findUnique({
      where: { id: siteId },
      select: { id: true, ...siteAuthzSelect(uid) },
    }),
  );
  let page = (await openPage(site, annotation.path, request)) ?? undefined;
  if (!isOwner) {
    if (!page) return { response: notFound() };
    const commenter = await authorizeVisitorComment(request, site);
    if (commenter && 'response' in commenter) return commenter;
    return { annotation, page, isOwner, authorName: commenter?.authorName };
  }
  if (!page) {
    page = (await loadCurrentPages(prisma, site, [annotation.path])).get(
      annotation.path,
    );
  }
  return { annotation, page, isOwner };
}
