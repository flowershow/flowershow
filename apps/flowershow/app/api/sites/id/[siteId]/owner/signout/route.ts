import type { SuccessResponse } from '@flowershow/api-contract';
import { NextResponse } from 'next/server';
import {
  isSameOriginRequest,
  ownerCookieAttributes,
  ownerCookieName,
} from '@/lib/site-owner-session';

/**
 * POST /_flowershow/site/signout  (site host; middleware rewrites it here;
 * `/_flowershow/owner/signout` routes the same)
 *
 * Clears the site cookie on this host. The account session on the cloud host
 * is untouched. Only from a page on this host: sibling `*.flowershow.me` sites
 * are same-site, so SameSite=Lax alone would let them sign visitors out.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'forbidden', error_description: 'Cross-origin request' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const response = NextResponse.json(
    { success: true } satisfies SuccessResponse,
    {
      headers: { 'Cache-Control': 'no-store' },
    },
  );
  response.cookies.set({
    name: ownerCookieName(),
    value: '',
    ...ownerCookieAttributes(0),
  });
  return response;
}
