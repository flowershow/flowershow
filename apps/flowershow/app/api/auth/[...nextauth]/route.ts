import type { NextRequest } from 'next/server';
import NextAuth from 'next-auth';
import { env } from '@/env.mjs';
import { failedEmailLinkLogin } from '@/lib/auth-redirect';
import { authOptions } from '@/server/auth';

const handler = NextAuth(authOptions);

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ nextauth: string[] }> },
): Promise<Response> {
  const response: Response = await handler(request, context);
  const location = response.headers.get('location');
  if (!location) return response;
  const login = failedEmailLinkLogin({
    requestUrl: request.url,
    location,
    // Not NextAuth's origin: NEXTAUTH_URL may name another host (it does
    // locally), and only the cloud host has the login page.
    baseUrl: `${env.VERCEL_URL ? 'https' : 'http'}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}`,
    allowedHosts: [
      env.NEXT_PUBLIC_HOME_DOMAIN,
      env.NEXT_PUBLIC_CLOUD_DOMAIN,
      env.NEXT_PUBLIC_ROOT_DOMAIN,
    ],
  });
  if (!login) return response;

  const headers = new Headers(response.headers);
  headers.set('location', login);
  return new Response(null, { status: response.status, headers });
}

export { handler as POST };
