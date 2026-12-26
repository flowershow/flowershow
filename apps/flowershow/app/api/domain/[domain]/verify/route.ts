import type { DomainVerification } from '@flowershow/api-contract';
import { NextResponse } from 'next/server';
import { checkDomain, validDomainRegex } from '@/lib/domains';

export async function GET(
  _req: Request,
  props: { params: Promise<{ domain: string }> },
) {
  const params = await props.params;
  const domain = decodeURIComponent(params.domain);

  if (!validDomainRegex.test(domain)) {
    return NextResponse.json({ error: 'Invalid domain' }, { status: 400 });
  }

  const { status, domainJson, configJson } = await checkDomain(domain);

  const response = NextResponse.json({
    status,
    domainJson,
    configJson,
  } satisfies DomainVerification);

  // Prevent caching at all levels - CDN, Vercel, and browser
  response.headers.set('Cache-Control', 'no-store, max-age=0');
  response.headers.set('CDN-Cache-Control', 'no-store, max-age=0');
  response.headers.set('Vercel-CDN-Cache-Control', 'no-store, max-age=0');

  return response;
}
