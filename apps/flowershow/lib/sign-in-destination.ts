import { getSiteOwnOrigin, isSiteOwnHost } from '@/lib/site-host';
import prisma from '@/server/db';

const SITE_SIGN_IN = /^\/api\/sites\/id\/([^/]+)\/owner\/authorize$/;
const INVITE = /^\/invite\/[^/]+$/;

type Parsed =
  | { kind: 'site'; siteId: string; host: string | null }
  | { kind: 'invite' };

/**
 * Whether a sign-in's `callbackUrl` leads to someone's site (its sign-in
 * handshake) or to an invite, i.e. the person came to read or join a site and
 * not to publish one. Anything else is null.
 */
export function parseSignInDestination(
  callbackUrl: string | null | undefined,
): Parsed | null {
  if (!callbackUrl) return null;
  try {
    // The base only completes a relative address.
    const url = new URL(callbackUrl, 'http://localhost');
    const siteId = SITE_SIGN_IN.exec(url.pathname)?.[1];
    if (siteId) {
      return {
        kind: 'site',
        siteId: decodeURIComponent(siteId),
        host: url.searchParams.get('host'),
      };
    }
    return INVITE.test(url.pathname) ? { kind: 'invite' } : null;
  } catch {
    return null;
  }
}

/**
 * Where a request to NextAuth will send the person once signed in: an email
 * link carries it, an OAuth provider's callback finds it in NextAuth's cookie.
 */
export function requestCallbackUrl(request: {
  url: string;
  cookies: { get(name: string): { value: string } | undefined };
}): string | null {
  return (
    new URL(request.url).searchParams.get('callbackUrl') ??
    request.cookies.get('__Secure-next-auth.callback-url')?.value ??
    request.cookies.get('next-auth.callback-url')?.value ??
    null
  );
}

/**
 * What the login page says the person is signing in to. A site's address comes
 * from the database: the `host` in the URL only picks between its own hosts,
 * so a made-up link cannot put another name on the page.
 */
export async function signInDestination(
  callbackUrl: string | null | undefined,
): Promise<{ kind: 'site'; host: string } | { kind: 'invite' } | null> {
  const parsed = parseSignInDestination(callbackUrl);
  if (parsed?.kind !== 'site') return parsed;
  try {
    const site = await prisma.site.findUnique({
      where: { id: parsed.siteId },
      select: { subdomain: true, customDomain: true, customDomainLiveAt: true },
    });
    if (!site) return null;
    const live = {
      subdomain: site.subdomain,
      customDomain: site.customDomainLiveAt ? site.customDomain : null,
    };
    if (parsed.host && isSiteOwnHost(parsed.host, live)) {
      return { kind: 'site', host: parsed.host.toLowerCase() };
    }
    const origin = getSiteOwnOrigin(site);
    return origin ? { kind: 'site', host: new URL(origin).host } : null;
  } catch (error) {
    // Only the wording depends on this: fall back to the plain login page.
    console.error('Login page site lookup failed:', error);
    return null;
  }
}
