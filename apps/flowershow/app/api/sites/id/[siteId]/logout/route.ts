import type { SuccessResponse } from '@flowershow/api-contract';
import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { SITE_ACCESS_COOKIE_NAME } from '@/lib/const';
import { isSameOriginRequest } from '@/lib/site-owner-session';
import prisma from '@/server/db';

/**
 * POST /api/sites/id/:siteId/logout
 *
 * Log out a visitor from a password-protected site.
 * Clears the site access cookie.
 *
 * No authentication required. Only from a page on this host: sibling
 * `*.flowershow.me` sites are same-site, so SameSite=Lax alone would let them
 * sign visitors out.
 *
 * Response: { success: true }
 */
export async function POST(
  request: NextRequest,
  props: { params: Promise<{ siteId: string }> },
) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: 'forbidden', error_description: 'Cross-origin request' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const { siteId } = await props.params;

  const site = await prisma.site.findUnique({
    where: {
      id: siteId,
    },
    select: { id: true, customDomain: true },
  });

  if (!site)
    return NextResponse.json({ success: true } satisfies SuccessResponse); // nothing to clear

  // must match original attributes (path, sameSite, secure, domain if set)
  (await cookies()).set({
    name: SITE_ACCESS_COOKIE_NAME(site.id),
    value: '',
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: 0, // delete
    path: '/',
    ...(site.customDomain ? { domain: site.customDomain } : {}),
  });

  return NextResponse.json({ success: true } satisfies SuccessResponse);
}
