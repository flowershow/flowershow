import type { SiteOwnerStatus } from '@flowershow/api-contract';
import { type NextRequest, NextResponse } from 'next/server';
import { roleAllows } from '@/lib/site-authz';
import { getSiteViewer } from '@/lib/site-viewer';

/**
 * GET /_flowershow/site/me  (site host; middleware rewrites it here;
 * `/_flowershow/owner/me` routes the same)
 *
 * The current visitor's role on this site, derived now from the account the
 * site cookie identifies: `role` (null for anonymous visitors, non-members and
 * lapsed members), `isOwner` (can moderate: owner, admin or editor) and
 * `canComment`. Page HTML never reads that cookie, so pages stay anonymous and
 * cacheable; this per-viewer answer is never cached.
 */
export async function GET(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
  const { siteId } = await props.params;
  const viewer = await getSiteViewer(siteId, request.headers);
  const role = viewer && viewer.role !== 'lapsed' ? viewer.role : null;
  return NextResponse.json(
    {
      isOwner: roleAllows(role, 'publish'),
      role,
      canComment: roleAllows(role, 'comment'),
    } satisfies SiteOwnerStatus,
    {
      headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
    },
  );
}
