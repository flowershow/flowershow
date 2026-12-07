import type { NextRequest, NextResponse } from 'next/server';
import { siteAuthzSelect } from '@/lib/site-authz';
import prisma from '@/server/db';
import type { PageInfo } from './dto';
import { isMembersOnly } from '@/lib/privacy-mode';
import { accountAuthorName } from './author-name';
import { authorizeVisitorComment, errorResponse, siteManagerId } from './http';
import { annotationSiteSelect, loadCurrentPages, openPage } from './server';

/**
 * Gate for writes on one existing annotation (reply, resolve/reopen). The
 * annotation must belong to `siteId` (an id from another site is a 404), and
 * the caller must manage the site (owner or Premium editor; bearer token or
 * owner cookie) or be a visitor who may comment on the annotation's page right
 * now: on a members-only site that means a commenter or above. On a
 * members-only site every caller's account name (manager or commenter) comes
 * back as `authorName`, so the body's free-text name is never stored there.
 * Never trust the id alone.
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
      /**
       * Members-only sites: the caller's account name to store (null only if
       * the account vanished mid-request). Undefined on PUBLIC and PASSWORD
       * sites, where the body's name is used.
       */
      authorName?: string | null;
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

  const managerId = await siteManagerId(request, siteId, (uid) =>
    prisma.site.findUnique({
      where: { id: siteId },
      select: { id: true, ...siteAuthzSelect(uid) },
    }),
  );
  const isOwner = managerId !== null;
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
  if (isMembersOnly(site.privacyMode)) {
    const authorName = await accountAuthorName(prisma, managerId);
    return { annotation, page, isOwner, authorName };
  }
  return { annotation, page, isOwner };
}
